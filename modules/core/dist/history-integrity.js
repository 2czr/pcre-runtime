import { digest } from './retrieval.js';
import { assembled, layout, orderedChunks } from './chunk-integrity.js';
// A tombstoned successor must still invalidate its predecessor. RLS hides
// deleted rows from ordinary selects so this narrow predicate runs as owner.
export const integritySQL = `
CREATE FUNCTION current_history_record(rec text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM original o WHERE o.r=rec AND NOT o.deleted AND allowed(o.l,'read')
   AND o.valid_from<=statement_timestamp() AND (o.valid_until IS NULL OR o.valid_until>statement_timestamp())
   AND NOT EXISTS(SELECT FROM original n WHERE n.parent=o.r AND n.valid_from<=statement_timestamp()))
$$;
REVOKE ALL ON FUNCTION current_history_record(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_history_record(text) TO pcre_app;

-- Route once per library, including hidden successors in the version check.
CREATE FUNCTION current_history_set(lib text,ids text[]) RETURNS SETOF text
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 -- Pin the effective time once after lock acquisition. statement_timestamp()
 -- can predate a scheduled replacement if a task read had to wait.
 WITH moment AS MATERIALIZED (SELECT clock_timestamp() AS stamp)
 SELECT o.r FROM original o CROSS JOIN moment m WHERE o.l=lib AND o.r=ANY(ids) AND NOT o.deleted
   AND (SELECT allowed(lib,'read') AND allowed(lib,'retrieve') AND allowed(lib,'inject'))
   AND o.valid_from<=m.stamp AND (o.valid_until IS NULL OR o.valid_until>m.stamp)
   AND NOT EXISTS(SELECT FROM original n WHERE n.parent=o.r AND n.valid_from<=m.stamp)
$$;
REVOKE ALL ON FUNCTION current_history_set(text,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION current_history_set(text,text[]) TO pcre_app;

-- Task reads have one implicit transaction, including both audit events.
-- Never use the pre-lock snapshot for authorization or the response.
CREATE FUNCTION read_task_record(rec text,requested_project text,requested_task text)
RETURNS SETOF original LANGUAGE plpgsql VOLATILE SECURITY INVOKER
 SET search_path=pg_catalog,public,pg_temp SET plan_cache_mode=force_generic_plan ROWS 1 AS $$
DECLARE
 lib text; proj text; item original; task_key text; trace_key text; intact boolean;
 prior jsonb; updated jsonb;
BEGIN
 INSERT INTO audit(action) VALUES('read');
 IF requested_task IS NULL OR requested_task='' THEN
   RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND';
 END IF;
 SELECT o.l INTO lib FROM original o WHERE o.r=rec;
 IF lib IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock_shared(hashtextextended(lib,0));
   SELECT b.project INTO proj FROM library b WHERE b.l=lib AND b.state='ready';
 END IF;
 IF proj IS NULL OR (requested_project IS NOT NULL AND requested_project<>proj) THEN
   RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND';
 END IF;
 -- Match the compact JSON array encoding used by historyPlan and trace().
 trace_key:='['||to_json(proj)::text||','||to_json(requested_task)::text||']';
 task_key:=encode(sha256(convert_to('['||to_json(session_user::text)::text||','||
   substr(trace_key,2),'UTF8')),'hex');
 trace_key:=encode(sha256(convert_to(trace_key,'UTF8')),'hex');
 IF EXISTS(SELECT FROM original o WHERE o.r=rec AND o.l=lib AND o.origin LIKE 'pcre-archive/%') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(task_key,1));
 END IF;
 SELECT o.* INTO item FROM original o WHERE o.r=rec AND o.l=lib;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;
 IF encode(sha256(convert_to(item.body,'UTF8')),'hex')<>item.digest THEN
   RAISE EXCEPTION USING ERRCODE='P9001',MESSAGE='INTEGRITY';
 END IF;
 IF item.origin LIKE 'pcre-archive/%' THEN
   IF right(item.origin,65)<>'/'||task_key THEN
     RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND';
   END IF;
   SELECT count(ch.c)>0 AND bool_and(${layout})
     AND ${assembled} COLLATE "C"=o.body INTO intact
   FROM original o LEFT JOIN LATERAL (${orderedChunks}) ch ON true
   WHERE o.r=rec AND o.l=lib AND o.r IN (SELECT * FROM current_history_set(lib,ARRAY[rec]))
   GROUP BY o.r;
   IF intact IS NOT TRUE THEN RAISE EXCEPTION USING ERRCODE='P9002',MESSAGE='NOT_FOUND'; END IF;
   SELECT h.state INTO prior FROM history_state h
    WHERE h.l=lib AND h.task=task_key AND h.who=session_user FOR UPDATE;
   IF FOUND THEN
     SELECT jsonb_agg(CASE WHEN e.value->>'record'=item.r AND e.value->>'version'=item.v
                            AND e.value->>'source'=item.s AND e.value->>'digest'=item.digest
       THEN e.value||jsonb_build_object('reads',(e.value->>'reads')::bigint+1,'readSincePlan',true)
       ELSE e.value END ORDER BY e.n) INTO updated
       FROM jsonb_array_elements(prior->'rows') WITH ORDINALITY e(value,n);
     IF updated IS NOT NULL AND updated IS DISTINCT FROM prior->'rows' THEN
       UPDATE history_state h SET state=jsonb_set(prior,'{rows}',updated)
        WHERE h.l=lib AND h.task=task_key AND h.who=session_user;
     END IF;
   END IF;
 END IF;
 INSERT INTO audit(action,subject) VALUES('task:'||trace_key,
   json_build_object('stage','read','record',item.r,'version',item.v)::text);
 RETURN NEXT item;
END$$;
REVOKE ALL ON FUNCTION read_task_record(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_task_record(text,text,text) TO pcre_app;
`;
// Verify indexes against immutable source, including UTF-8 astral characters.
// Unique (record,position) plus count and stride prove there are no gaps.
export async function historyIntact(c, library, ids) {
    if (!ids.length)
        return true;
    const { rows } = await c.query(`
    SELECT o.r, count(ch.c)>0 AND bool_and(${layout})
      AND ${assembled} COLLATE "C"=o.body AS intact
    FROM original o LEFT JOIN LATERAL (${orderedChunks}) ch ON true
    WHERE o.l=$1 AND o.r=ANY($2::text[]) AND o.r IN (SELECT * FROM current_history_set($1,$2::text[]))
    GROUP BY o.r`, [library, ids]);
    return rows.length === ids.length && rows.every(r => r.intact === true);
}
// Retain the prefix, one literal copy of every repeated fact, its delimiter
// and exact multiplicity. Never fold arbitrary prose, instructions or code.
export function repeatSuffix(body, record) {
    const last = body.at(-1);
    if (!last || !'；;。！\n'.includes(last))
        return;
    const end = body.lastIndexOf(last, body.length - 2);
    const start = body.lastIndexOf(last, end - 1);
    if (end <= 0 || start < 0 || end - start !== body.length - end - 1)
        return;
    const unit = body.slice(end + 1);
    let pos = body.length, count = 0;
    while (pos >= unit.length && body.startsWith(unit, pos - unit.length)) {
        pos -= unit.length;
        count++;
    }
    const head = body.slice(0, pos);
    if (count < 3 || head + unit.repeat(count) !== body)
        return;
    const marker = '[PCRE ×' + count + ' ' + record + '] ';
    return { text: head + marker + unit, offset: pos, count, unitHash: digest(unit) };
}
export function restoreSuffix(text, record, v) {
    const marker = '[PCRE ×' + v.count + ' ' + record + '] ';
    if (!Number.isSafeInteger(v.offset) || v.offset < 0 || !Number.isSafeInteger(v.count) || v.count < 3 ||
        !text.startsWith(marker, v.offset))
        throw Error('HISTORY_ENCODING');
    const unit = text.slice(v.offset + marker.length);
    if (!unit || unit.length * v.count + v.offset > 32768 || digest(unit) !== v.unitHash)
        throw Error('HISTORY_ENCODING');
    return text.slice(0, v.offset) + unit.repeat(v.count);
}
// Open prose is only shortened when a literal paragraph has already appeared.
// The back reference is a one-based line index, never executable text.
export function foldParagraphs(body) {
    if (!body.includes('\n') || body.includes('[PCRE ↩'))
        return;
    const lines = body.split('\n');
    const first = new Map();
    const text = lines.map((line, i) => {
        if (line.length < 32)
            return line;
        const prior = first.get(line);
        if (prior !== undefined)
            return '[PCRE ↩' + (prior + 1) + ']';
        first.set(line, i);
        return line;
    }).join('\n');
    if (text === body)
        return;
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i++) {
        const match = /^\[PCRE ↩([1-9]\d*)\]$/u.exec(parts[i]);
        if (match)
            parts[i] = parts[Number(match[1]) - 1];
    }
    if (parts.join('\n') === body)
        return text;
}
// Apply feedback only to the exact verified task, principal, record and version.
// Use the same transaction lock as historyPlan to avoid lost increments.
// actor must come from session_user on this transaction's connection.
export async function noteHistoryRead(c, project, task, rows, actor) {
    if (!rows.length)
        return;
    const l = rows[0].l;
    const key = digest(JSON.stringify([actor, project, task]));
    if (rows.some(r => r.l !== l || !r.origin.endsWith('/' + key)))
        return;
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [key]);
    const prior = (await c.query('SELECT state FROM history_state WHERE l=$1 AND task=$2 AND who=session_user FOR UPDATE', [l, key])).rows[0];
    if (!prior)
        return;
    const selected = new Map(rows.map(r => [r.r, r]));
    let changed = false;
    for (const r of prior.state.rows) {
        const row = selected.get(r.record);
        if (!row || r.version !== row.v || r.digest !== row.digest || r.source !== row.s)
            continue;
        r.reads++;
        r.readSincePlan = true;
        changed = true;
    }
    if (changed)
        await c.query('UPDATE history_state SET state=$3 WHERE l=$1 AND task=$2 AND who=session_user', [l, key, prior.state]);
}
