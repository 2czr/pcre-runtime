import { archiveEvent, splitChunks } from './archive.js';
import { measureFrame } from './database-timing.js';
export { backup, restore } from './recovery.js';
import { deliverySchema, preparePrefix, prefixPolicies } from './prefix.js';
import { fieldRequest, qualify, usage as readUsage } from './admission.js';
import { factLabel, keywordRequest, locateFacts, qualifyAttributes, spokenRequest } from './attributes.js';
import { toolWindow, toolReceipt, projectTools, confirmTools } from './tool-window.js';
import { restoreWindow, readWindow, historyReceipt, confirmHistory } from './restore-window.js';
import { forgetHistoryFeatures, planCommand, ruleCommand, projectHistory, policy as historyPolicy } from './history-policy.js';
import { resolveQuestion } from './dialogue.js';
import { planHistory, advise } from './history.js';
import { historyIntact, noteHistoryRead } from './history-integrity.js';
import { activeCache, DerivedCache } from './cache.js';
import { Monitor } from './monitor.js';
export { prefixPolicies } from './prefix.js';
export { Monitor } from './monitor.js';
import { workspace, compress } from './workspace.js';
import { lookupSchema, verifyLookup, renderLookup } from './lookup.js';
import { govern, operations } from './governance.js';
export { compress } from './workspace.js';
import { z } from 'zod';
import { id, parseId, scope, verbs } from './schema.js';
import { digest, rank, indexLabel } from './retrieval.js';
export { bootstrap, createController, provision, id, parseId } from './schema.js';
export { encoder } from './retrieval.js';
const text = z.string().trim().min(1).max(32768);
const body = z
    .string()
    .min(1)
    .refine((s) => !!s.trim() && Buffer.from(s).toString() === s && !s.includes('\0'));
const target = { project: scope, topic: scope.optional() };
const query = { ...target, query: text.max(256), limit: z.int().min(1).max(30).default(5) };
const budget = z.int().min(0).max(1000000);
const commands = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('endTask'), project: scope, task: scope, library: scope, generation: z.int().positive() }),
    restoreWindow,
    toolWindow,
    planCommand,
    z.strictObject({
        op: z.literal('archive'), task: scope, project: scope, library: scope, event: scope,
        role: z.enum(['user', 'assistant', 'checkpoint', 'tool']), body: body.max(196608),
        parent: scope.optional(),
    }),
    z.strictObject({ op: z.literal('resume'), task: scope, project: scope, library: scope,
        role: z.enum(['user', 'assistant', 'checkpoint', 'tool']), limit: z.int().min(1).max(30).default(1) }),
    z.strictObject({ op: z.literal('outcome'), task: scope, project: scope,
        stage: z.enum(['model', 'tool']), status: z.enum(['completed', 'failed', 'cancelled']) }),
    z.strictObject({
        op: z.literal('save'),
        library: scope,
        event: scope,
        body: body.max(32768),
        source: text.max(256),
        parent: scope.optional(),
        validFrom: z.iso.datetime().optional(),
        validUntil: z.iso.datetime().optional(),
        links: z.array(scope).max(12).default([]),
    }),
    z.strictObject({ op: z.enum(['delete', 'restore']), record: scope, library: scope }),
    z.strictObject({
        op: z.literal('compress'),
        record: scope,
        query: text.max(256),
        level: z.union([z.literal(1), z.literal(2)]),
    }),
    z.strictObject({ op: z.literal('read'), record: scope, task: scope.optional(), project: scope.optional() }),
    z.strictObject({ op: z.literal('search'), ...query, mode: z.literal('allTerms').optional() }),
    z.strictObject({
        op: z.literal('context'),
        lookup: lookupSchema.optional(),
        delivery: deliverySchema.optional(),
        toolReceipt: toolReceipt.optional(),
        opaqueExchange: z.literal(true).optional(),
        historyReceipt: historyReceipt.optional(),
        ...query,
        task: scope.optional(),
        previous: text.max(256).optional(),
        priorTurns: z.array(text.max(256)).max(8).optional(),
        supplied: z.array(body.max(32768)).max(8).refine(rows => rows.reduce((n, s) => n + s.length, 0) <= 32768).optional(),
        needs: z.array(text.max(100)).max(6).optional(),
        current: body.max(32768),
        shared: body.max(262144).optional(),
        window: budget,
        evidenceBudget: budget.optional(),
        overhead: budget.default(0),
        reserve: budget.default(0),
    }),
    z.strictObject({ op: z.literal('libraries'), ...target }),
]);
const admin = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('trace'), harness: scope, project: scope, task: scope, login: scope, after: z.int().nonnegative().default(0) }),
    ruleCommand,
    ...operations,
    z.strictObject({
        op: z.literal('create'),
        harness: scope,
        partition: scope.default('history'),
        project: scope,
        topic: scope,
    }),
    z.strictObject({
        op: z.literal('grant'),
        login: scope,
        library: scope,
        role: z.enum(['reader', 'editor']),
        actions: z.array(z.enum(verbs).exclude(['manage_policy', 'manage_partition'])).max(8),
    }),
    z.strictObject({ op: z.literal('revoke'), login: scope, library: scope }),
    z.strictObject({ op: z.literal('rebuild'), library: scope }),
]);
export class Fault extends Error {
    status;
    constructor(status, code) {
        super(code);
        this.status = status;
    }
}
const fail = (code = 'NOT_FOUND') => {
    throw new Fault(404, code);
};
const mandatory = (row) => row ?? fail();
const auditedBegin = {
    search: "BEGIN; INSERT INTO audit(action) VALUES('search')",
    context: "BEGIN; INSERT INTO audit(action) VALUES('context')",
    historyPlan: "BEGIN; INSERT INTO audit(action) VALUES('historyPlan')",
    archive: "BEGIN; INSERT INTO audit(action) VALUES('archive')",
};
// PostgreSQL's simple multi-statement protocol accepts no bind parameters.
// Encode every dynamic value as UTF-8 hex. Neither the value nor its delimiters
// enter SQL syntax. Keep permission checks in a fresh statement after routing.
const sqlText = (s) => s === undefined ? 'NULL' :
    "convert_from(decode('" + Buffer.from(s, 'utf8').toString('hex') + "','hex'),'UTF8')";
async function transaction(pool, fn, auditOp, timings, beginWithSearch = false, auditOnly = false, prefixBatch) {
    const queued = performance.now();
    const c = await pool.connect();
    if (timings)
        elapsed(timings, 'connect', queued);
    const acquired = performance.now();
    try {
        let lockedRoutes;
        if (prefixBatch) {
            const opening = await c.query(auditedBegin.context + '; SELECT * FROM routed(' +
                sqlText(prefixBatch.project) + ',' + sqlText(prefixBatch.topic) + ',true)');
            lockedRoutes = opening[2].rows;
        }
        else if (!beginWithSearch && !auditOnly) {
            await c.query(auditOp ? auditedBegin[auditOp] : 'BEGIN');
        }
        if (timings)
            elapsed(timings, 'beginAudit', acquired);
        const result = await fn(c, lockedRoutes);
        const committing = performance.now();
        if (prefixBatch) {
            if (!prefixBatch.trace)
                throw new Fault(500, 'MISSING_CONTEXT_TRACE');
            const action = 'task:' + digest(JSON.stringify([prefixBatch.project, prefixBatch.task]));
            await c.query('INSERT INTO audit(action,subject) VALUES(' + sqlText(action) + ',' +
                sqlText(JSON.stringify(prefixBatch.trace)) + '); COMMIT');
        }
        else if (!auditOnly)
            await c.query('COMMIT');
        if (timings)
            elapsed(timings, 'commit', committing);
        return result;
    }
    catch (e) {
        if (!auditOnly)
            await c.query('ROLLBACK');
        throw e;
    }
    finally {
        c.release();
    }
}
async function lock(c, l, exclusive = false) {
    await c.query('SELECT pg_advisory_xact_lock' + (exclusive ? '' : '_shared') + '(hashtextextended($1,0))', [l]);
}
async function audit(c, action, subject) {
    await c.query('INSERT INTO audit(action,subject) VALUES($1,$2)', [action, subject]);
}
async function trace(c, project, task, details) {
    await audit(c, 'task:' + digest(JSON.stringify([project, task])), JSON.stringify(details));
}
async function index(c, row, prior = new Map()) {
    const { ids, parts } = splitChunks(row.body, prior);
    await c.query('INSERT INTO chunk SELECT x.c,$1,$2,$3,$4,$5,$6,$7,(x.n-1)*96,x.part FROM unnest($8::text[],$9::text[]) WITH ORDINALITY AS x(c,part,n)', [row.h, row.p, row.l, row.r, row.k, row.v, row.s, ids, parts]);
}
function verify(row) {
    if (digest(row.body) !== row.digest)
        throw new Fault(503, 'INTEGRITY');
    return row;
}
async function original(c, record, inject = false) {
    const r = parseId('record', record);
    // The locator may wait on a concurrent revoke. Only use it for the lock.
    // Read the content with a new statement snapshot after acquiring that lock.
    const l = mandatory((await c.query('SELECT l, pg_advisory_xact_lock_shared(hashtextextended(l,0)) FROM original WHERE r=$1', [r])).rows[0]).l;
    return lockedOriginal(c, r, l, inject);
}
async function lockedOriginal(c, r, l, inject = false) {
    return verify(mandatory((await c.query("SELECT * FROM original WHERE r=$1 AND l=$3 AND (NOT $2::boolean OR (allowed(l,'retrieve') AND allowed(l,'inject')))", [r, inject, l])).rows[0]));
}
async function save(c, x, legacy) {
    const l = parseId('library', x.library);
    await lock(c, l);
    const lib = mandatory((await c.query("SELECT * FROM library WHERE l=$1 AND allowed(l,'write')", [l])).rows[0]);
    return saveLocked(c, x, lib, legacy);
}
// Both callers have locked this library and checked allowed(l,'write').
async function saveLocked(c, x, lib, legacy) {
    const l = lib.l;
    if (l !== parseId('library', x.library))
        fail();
    const parent = x.parent ? await original(c, x.parent) : undefined;
    if (parent && x.source.startsWith('pcre-archive/') && parent.origin !== x.source)
        throw new Fault(409, 'WRONG_TASK');
    if (parent?.origin.startsWith('pcre-archive/') && parent.origin !== x.source)
        fail();
    if (parent && parent.l !== l)
        throw new Fault(409, 'WRONG_LIBRARY');
    if (parent && !(await c.query("SELECT allowed($1,'cross_reference') AS ok", [l])).rows[0].ok)
        throw new Fault(403, 'LINK_DENIED');
    if (x.validUntil || parent) {
        const ok = (await c.query("SELECT (coalesce($1::timestamptz,now()) < coalesce($2::timestamptz,'infinity')) AND NOT EXISTS (SELECT FROM original WHERE r=$3 AND valid_from>coalesce($1::timestamptz,now())) AS ok", [x.validFrom, x.validUntil, parent?.r])).rows[0].ok;
        if (!ok)
            throw new Fault(409, 'INVALID_VERSION_INTERVAL');
    }
    const refs = [...new Set(x.links.map((t) => parseId('record', t)))].sort();
    const r = legacy ? parseId('record', legacy) : id('record');
    const params = [
        r,
        lib.h,
        lib.p,
        l,
        parent?.k ?? id('knowledge'),
        id('version'),
        id('source'),
        x.event,
        x.body,
        digest(x.body),
        x.source,
        parent?.r,
        x.validFrom,
        x.validUntil,
    ];
    const saved = (await c.query('INSERT INTO original(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,coalesce($13,now()),$14) ON CONFLICT(h,l,event) DO NOTHING RETURNING *', params)).rows[0];
    if (!saved) {
        const prior = verify(mandatory((await c.query('SELECT * FROM original WHERE l=$1 AND event=$2', [l, x.event])).rows[0]));
        if (prior.digest !== params[9] ||
            prior.origin !== x.source ||
            (legacy && prior.r !== r) ||
            (prior.parent ?? undefined) !== parent?.r ||
            (x.validFrom && +new Date(x.validFrom) !== +prior.valid_from) ||
            (x.validUntil ? +new Date(x.validUntil) : null) !==
                (prior.valid_until ? +prior.valid_until : null) ||
            JSON.stringify(refs) !==
                JSON.stringify((await c.query('SELECT target FROM edge WHERE r=$1 ORDER BY target', [prior.r])).rows.map((row) => row.target)))
            throw new Fault(409, 'EVENT_CONFLICT');
        return { record: prior.r, replayed: true };
    }
    await index(c, saved);
    for (const target of refs)
        await c.query('INSERT INTO edge VALUES($1,$2,$3,$4,$5)', [
            lib.h,
            lib.p,
            l,
            r,
            parseId('record', target),
        ]);
    return { record: r, replayed: false };
}
async function saveHistory(c, l, items) {
    const lib = mandatory((await c.query("SELECT l,h,p FROM library WHERE l=$1 AND allowed(l,'write')", [l])).rows[0]);
    if (lib.l !== parseId('library', l))
        fail();
    const one = (m) => saveLocked(c, { op: 'save', library: l, event: m.event, body: m.body, source: m.source, links: [] }, lib);
    for (let start = 0; start < items.length;) {
        let end = start, chars = 0;
        while (end < items.length && end - start < 32 && chars + items[end].body.length <= 131072)
            chars += items[end++].body.length;
        if (end === start)
            throw new Fault(400, 'HISTORY_BATCH');
        const batch = items.slice(start, end);
        start = end;
        if (batch.length === 1) {
            await one(batch[0]);
            continue;
        }
        const data = batch.map(m => ({
            r: id('record'), k: id('knowledge'), v: id('version'), s: id('source'),
            event: m.event, body: m.body, digest: digest(m.body), origin: m.source,
        }));
        const inserted = await c.query(`
      INSERT INTO original(r,h,p,l,k,v,s,event,body,digest,origin,parent,valid_from,valid_until)
      SELECT a.r,$1,$2,$3,a.k,a.v,a.s,a.event,a.body,a.digest,a.origin,NULL,now(),NULL
      FROM jsonb_to_recordset($4::jsonb) AS a(r text,k text,v text,s text,event text,body text,digest text,origin text)
      ON CONFLICT(h,l,event) DO NOTHING RETURNING r`, [lib.h, lib.p, l, JSON.stringify(data)]);
        const fresh = new Set(inserted.rows.map(r => r.r));
        const parts = [];
        for (const [i, { r, k, v, s, body }] of data.entries()) {
            // A concurrent replay must pass every normal conflict check.
            if (!fresh.has(r)) {
                await one(batch[i]);
                continue;
            }
            const letters = Array.from(body);
            for (let position = 0; position < letters.length; position += 96)
                parts.push({ c: id('chunk'), r, k, v, s, pos: position, part: letters.slice(position, position + 112).join('') });
        }
        if (parts.length)
            await c.query(`
      INSERT INTO chunk(c,h,p,l,r,k,v,s,position,part)
      SELECT a.c,$1,$2,$3,a.r,a.k,a.v,a.s,a.pos,a.part FROM
        jsonb_to_recordset($4::jsonb) AS a(c text,r text,k text,v text,s text,pos int,part text)`, [lib.h, lib.p, l, JSON.stringify(parts)]);
    }
}
async function routes(c, x, inject = false) {
    return (await c.query('SELECT * FROM routed($1,$2,$3)', [x.project, x.topic, inject])).rows;
}
function elapsed(t, key, start) {
    t[key] = (t[key] ?? 0) + performance.now() - start;
}
// Standalone, delimited identifiers can be verified literally against originals.
// A miss, an unbounded query or any semantic/context request uses the full ranker.
const identifier = /^[\p{L}]{1,24}\d{1,18}(?:[-/_.]\d{1,18}){1,4}[。！!;；]$/u;
async function search(c, x, embed, t, counters, begin = false, history, historyOnly = false, plannedField) {
    const inject = x.op === 'context';
    const started = performance.now();
    if (!inject && !begin && !embed && !counters && x.topic && identifier.test(x.query)) {
        const libraries = await routes(c, x);
        elapsed(t, 'route', started);
        const scan = performance.now();
        const result = await c.query(`WITH live AS MATERIALIZED (
      SELECT o.* FROM original o WHERE o.l=ANY($1::text[]) AND o.valid_from<=now()
    ), found AS MATERIALIZED (
      SELECT a.r,a.l,strpos(a.body,$2)-1 AS pos FROM live a
      WHERE a.origin NOT LIKE 'pcre-archive/%' AND (a.valid_until IS NULL OR a.valid_until>now())
      AND a.r NOT IN (SELECT superseded_records($1::text[]))
    )
    SELECT a.*,ch.c FROM found f JOIN live a ON a.r=f.r
    JOIN chunk ch ON ch.r=f.r AND ch.position=(f.pos/96)*96
    WHERE f.pos>=0 ORDER BY f.pos,a.created,a.r LIMIT $3`, [libraries.map(b => b.l), x.query, x.limit]);
        elapsed(t, 'scan', scan);
        if (result.rows.length) {
            const seen = new Set();
            const hits = result.rows.map(verify).filter(row => !seen.has(row.digest) && seen.add(row.digest))
                .map(row => ({ ...row, score: 1, channels: ['literal'] }));
            t.candidates = result.rows.length;
            elapsed(t, 'retrieval', started);
            return { libraries, hits, semantic: false, admission: undefined };
        }
    }
    const cache = activeCache.getStore();
    let info, docs;
    let repeat;
    let rankingKey;
    let fieldKey;
    const values = [x.project, x.topic, inject, x.query];
    if (cache && !counters && !(x.op === 'context' && x.lookup)) {
        // An optional delivery scope can only narrow the freshly locked RLS routes.
        // No previous prefix or earlier task is trusted as proof of access.
        const key = JSON.stringify([
            x.project,
            x.topic,
            historyOnly ? 'only-history' : history,
            (historyOnly || history) && x.op === 'context' ? x.task : null,
        ]);
        if (historyOnly && (!begin || !inject || history))
            throw new Fault(503, 'INVALID_ROUTE');
        const slot = historyOnly || history ? cache.delivery : cache.ordinary;
        const existing = slot.frame;
        const prev = existing && existing.key === key && existing.until > Date.now() ? existing : undefined;
        // The simple multi-statement protocol has no bound parameters. Only
        // fixed tokens and UTF-8 hex digits cross the SQL grammar boundary.
        const arg = sqlText;
        const cached = prev?.scores.get(x.query);
        // A named field query has a resolved plan before routing. Only its
        // locators can be reused. Include partial coverage, task and library scope
        // in the key. Admission, original reads and delivery still run every time.
        if (x.op === 'search' && !embed && !history && !historyOnly && !plannedField && !prev) {
            rankingKey = digest(JSON.stringify([key, x.query, x.limit]));
            repeat = cache.lookupRanking(rankingKey);
        }
        else if (x.op === 'context' && !embed && !prev && !historyOnly &&
            !x.lookup && !x.needs?.length && plannedField && 'facts' in plannedField) {
            fieldKey = digest(JSON.stringify(['fields', key, x.task, x.query, x.limit, plannedField]));
            repeat = cache.lookupFields(fieldKey);
        }
        const known = repeat ? '=' + repeat.stamp : cached ? '=' + prev.stamp : prev?.stamp;
        const first = inject
            ? "BEGIN; INSERT INTO audit(action) VALUES('context'); "
            : "BEGIN; INSERT INTO audit(action) VALUES('search'); ";
        const row = begin
            ? (await c.query(first +
                'SELECT * FROM candidate_frame(' +
                [
                    arg(x.project),
                    arg(x.topic),
                    inject ? 'true' : 'false',
                    arg(x.query),
                    arg(known),
                    ...(historyOnly ? ['NULL', 'true'] : []),
                ].join(',') +
                ')'))[2].rows[0]
            : (await c.query(history
                ? {
                    name: 'pcre-history-frame-v2',
                    text: 'SELECT * FROM candidate_frame($1,$2,$3,$4,$5,$6)',
                    values: [...values, known, history],
                }
                : {
                    name: 'pcre-frame-v1',
                    text: 'SELECT * FROM candidate_frame($1,$2,$3,$4,$5)',
                    values: [...values, known],
                })).rows[0];
        info = row;
        const hit = row.items === null && prev && row.stamp === prev.stamp;
        if (repeat && (row.items !== null || row.stamp !== repeat.stamp || row.scores !== null))
            repeat = undefined;
        const items = repeat ? [] : hit ? prev.items : mandatory(row.items);
        if (hit && row.scores === null && cached)
            row.scores = cached;
        if (hit && prev.scores.size < 64 && row.scores)
            prev.scores.set(x.query, row.scores);
        if (items.some((item) => !Number.isFinite(row.scores?.[item[5]])))
            throw new Fault(503, 'INDEX_MISMATCH');
        t.frameHit = hit ? 1 : 0;
        t.rankingHit = repeat ? 1 : 0;
        if (!hit && !repeat) {
            for (const item of items)
                item[6] = indexLabel(item[2]);
            slot.remember(items.length && items.length <= 1024
                ? { key, stamp: row.stamp, until: Date.now() + 30000, items, scores: new Map([[x.query, row.scores]]) }
                : undefined);
        }
        docs = items.map(([r, c, part, brief, related, slot, label]) => ({
            r,
            c,
            part,
            label,
            brief,
            related: related ?? [],
            similarity: row.scores[slot],
        }));
    }
    else {
        const data = await c.query(history
            ? {
                name: 'pcre-history-rows-v2',
                text: 'SELECT * FROM candidate_rows($1,$2,$3,$4,$5)',
                values: [...values, history],
            }
            : {
                name: 'pcre-candidates-v3',
                text: 'SELECT * FROM candidate_rows($1,$2,$3,$4)',
                values,
            });
        info = data.rows[0];
        docs = data.rows.slice(1);
    }
    t.candidates = repeat?.candidates ?? docs.length;
    const libs = info.meta, ids = libs.map((b) => b.l);
    const dbTime = performance.now() - started;
    measureFrame(t, dbTime, info.route_ms, info.projection_ms);
    const ranking = performance.now();
    const measure = embed
        ? async (text) => {
            const before = performance.now();
            try {
                return await embed(text);
            }
            finally {
                elapsed(t, 'model', before);
            }
        }
        : undefined;
    const request = repeat || (x.op === 'context' && x.lookup)
        ? undefined
        : (plannedField ?? fieldRequest(x.query) ?? keywordRequest(x.query, docs) ?? spokenRequest(x.query, docs));
    const field = x.op === 'context' ? (repeat ? plannedField : request) : undefined;
    const facts = field && 'facts' in field ? field.facts : undefined;
    let matches = repeat ? structuredClone(repeat.matches) : await rank(x.query, docs, measure);
    // Use the same locked, authorized frame for every subquery. Keep raw
    // search candidates after the named matches, but admit only proven facts.
    if (request && 'facts' in request) {
        const ranked = new Map(matches);
        const located = new Map();
        for (const [r, c] of locateFacts(request.facts, docs)) {
            const match = ranked.get(r);
            located.set(r, {
                score: match?.score ?? 0,
                c,
                channels: [...(match?.channels ?? []), 'attribute'],
            });
        }
        if (!field)
            for (const [r, match] of ranked)
                if (!located.has(r))
                    located.set(r, match);
        matches = [...located];
    }
    if (cache && rankingKey && !repeat && docs.length > 1024)
        cache.rememberRanking({ key: rankingKey, stamp: info.stamp, candidates: docs.length, matches });
    if (cache && fieldKey && !repeat && docs.length > 1024 && matches.length <= x.limit + 12)
        cache.rememberFields({ key: fieldKey, stamp: info.stamp, candidates: docs.length, matches });
    elapsed(t, 'rank', ranking);
    const hits = [], seen = new Set();
    const reading = performance.now();
    // A single-chunk original is read by stable record ID in the candidate JOIN.
    // Longer originals still use bounded post-ranking batches, never a cross-request cache.
    const short = new Map();
    for (const d of docs)
        if (d.brief)
            short.set(d.r, d.brief);
    if (counters)
        Object.assign(counters, {
            candidates: docs.length,
            inlineOriginals: short.size,
            batchReadQueries: 0,
            batchOriginals: 0,
        });
    // The shared locks are retained until commit. RLS and action checks also run at read-back.
    const bound = field ? Math.min(matches.length, x.limit + 12) : matches.length;
    const truncated = !!facts && matches.length > bound;
    const inspected = [];
    let checkedRows = 0;
    const step = facts ? Math.max(1, bound) : x.limit;
    for (let offset = 0; offset < bound && !truncated; offset += step) {
        const batch = matches.slice(offset, Math.min(bound, offset + step));
        const pending = batch.map(([r]) => r).filter((r) => !short.has(r));
        const originals = pending.length
            ? await c.query({
                name: 'pcre-readback-v2',
                text: "SELECT * FROM original WHERE r=ANY($1::text[]) AND l=ANY($2::text[]) AND l IN(SELECT accessible('retrieve')) AND (NOT $3::boolean OR l IN(SELECT accessible('inject')))",
                values: [pending, ids, inject],
            })
            : { rows: [] };
        t.batchReads = (t.batchReads ?? 0) + Number(pending.length > 0);
        t.readRows = (t.readRows ?? 0) + originals.rows.length;
        if (counters && pending.length) {
            counters.batchReadQueries++;
            counters.batchOriginals += originals.rows.length;
        }
        const rows = new Map(originals.rows.map((row) => [row.r, row]));
        for (const [r, match] of batch) {
            const row = verify(mandatory(short.has(r) ? { ...short.get(r) } : rows.get(r)));
            if (/^pcre-archive\/(?:assistant|checkpoint|tool|user)\//u.test(row.origin))
                continue;
            if (short.has(r))
                for (const field of ['created', 'valid_from', 'valid_until'])
                    if (row[field])
                        row[field] = new Date(row[field]);
            if (field)
                inspected.push(row);
            if (seen.has(row.digest))
                continue;
            hits.push({ ...row, ...match });
            seen.add(row.digest);
            checkedRows++;
            if (!field && hits.length === x.limit)
                break;
        }
        if (!facts && (field ? qualify(field, hits, x.limit).rows.length > 0 : hits.length >= x.limit))
            break;
    }
    const factProof = field && 'facts' in field ? qualifyAttributes(field, hits, x.limit) : undefined;
    let proof = factProof ?? (field ? qualify(field, hits, x.limit) : null);
    if (truncated && proof)
        proof.kind = 'verification-limit';
    // A current scoped document may name a file/key whose body shares no query
    // vocabulary. Only resolve a single missing pointer inside its own library.
    // This is a database source label, never a filesystem or network location.
    let follow = 0, followed = 0, followTokens = 0;
    if (field &&
        proof &&
        'pointer' in proof &&
        proof.pointer &&
        x.op === 'context' &&
        x.delivery?.history === 'search' &&
        x.current.trim() === x.query &&
        !x.needs?.length &&
        !x.lookup) {
        const { row, path } = proof.pointer;
        if (!path.startsWith('pcre-archive/') && ids.includes(row.l) && !inspected.some((r) => r.origin === path && r.l === row.l)) {
            follow = 1;
            const related = await c.query(`SELECT o.* FROM original o
         WHERE o.l=$1 AND o.origin=$2 AND o.l IN (SELECT * FROM public.accessible('inject'))
         AND o.l IN (SELECT * FROM public.accessible('retrieve'))
         AND o.valid_from<=statement_timestamp() AND (o.valid_until IS NULL OR o.valid_until>statement_timestamp())
         AND current_history_record(o.r)
         AND EXISTS(SELECT FROM original p WHERE p.r=$3 AND p.l=o.l AND p.valid_from<=statement_timestamp()
           AND (p.valid_until IS NULL OR p.valid_until>statement_timestamp())
           AND current_history_record(p.r))
         ORDER BY o.r LIMIT 2`, [row.l, path, row.r]);
            const found = related.rows.map(verify);
            followed = found.length;
            followTokens = readUsage(found, 0).originalTokens;
            t.batchReads = (t.batchReads ?? 0) + 1;
            t.readRows = (t.readRows ?? 0) + found.length;
            inspected.push(...found);
            if (found.length === 1 && found[0].r !== row.r) {
                const resolved = qualify(field, [row, found[0]], x.limit);
                if (resolved.kind === 'linked' && resolved.rows[0].r === row.r)
                    proof = resolved;
            }
        }
    }
    const admission = proof
        ? {
            kind: proof.kind,
            ...(factProof
                ? {
                    missing: factProof.missing,
                    conflicts: factProof.conflicts,
                    requested: facts?.map(factLabel),
                }
                : {}),
            follow,
            followed,
            followTokens,
            ...readUsage(inspected, x.limit),
            ranked: matches.length,
            checkedRows,
            inline: short.size,
            batches: t.batchReads ?? 0,
            returned: t.readRows ?? 0,
        }
        : undefined;
    elapsed(t, 'readback', reading);
    elapsed(t, 'retrieval', started);
    return {
        libraries: libs,
        hits: proof?.rows ?? hits,
        semantic: !!embed,
        ...(admission ? { admission } : {}),
    };
}
export class Core {
    app;
    embed;
    monitor;
    advisor;
    advisorTimeout;
    cache = new DerivedCache();
    policies;
    constructor(app, embed, monitor = new Monitor(), policies = [], advisor, advisorTimeout = 250) {
        this.app = app;
        this.embed = embed;
        this.monitor = monitor;
        this.advisor = advisor;
        this.advisorTimeout = advisorTimeout;
        this.policies = prefixPolicies.parse(policies);
    }
    async execute(input, t = {}) {
        const start = performance.now();
        try {
            return await activeCache.run(this.cache, () => this.dispatch(input, t));
        }
        finally {
            elapsed(t, 'core', start);
        }
    }
    async dispatch(input, t) {
        const x = commands.parse(input);
        if (x.op === 'archive' && !x.parent && (x.role === 'tool' || x.body.length <= 32768)) {
            const queued = performance.now();
            const c = await this.app.connect();
            elapsed(t, 'connect', queued);
            try {
                return await archiveEvent(c, x);
            }
            catch (error) {
                const code = error.code;
                if (code === 'P9002')
                    return fail();
                if (code === 'P9001')
                    throw new Fault(503, 'INTEGRITY');
                if (code === 'P9003')
                    throw new Fault(409, 'EVENT_CONFLICT');
                if (code === 'P9004')
                    throw new Fault(503, 'ARCHIVE_MISMATCH');
                throw error;
            }
            finally {
                c.release();
            }
        }
        if (x.op === 'read') {
            if (x.project && !x.task)
                fail();
            // Task reads must still verify their archive, record feedback and trace.
            const record = parseId('record', x.record);
            const queued = performance.now();
            const client = await this.app.connect();
            elapsed(t, 'connect', queued);
            const start = performance.now();
            try {
                return verify(mandatory((await client.query(x.task ? 'SELECT * FROM read_task_record($1,$2,$3)' : 'SELECT * FROM read_unscoped_record($1)', x.task ? [record, x.project, x.task] : [record])).rows[0]));
            }
            catch (error) {
                const code = error.code;
                if (code === 'P9002')
                    throw new Fault(404, 'NOT_FOUND');
                if (code === 'P9001')
                    throw new Fault(503, 'INTEGRITY');
                throw error;
            }
            finally {
                elapsed(t, 'readback', start);
                client.release();
            }
        }
        if (x.op === 'search' && x.mode === 'allTerms') {
            const terms = [...new Set(x.query.split(/\s+/u))];
            if (!x.topic || terms.length > 8 || terms.some(term => term.includes('\0')))
                throw new Fault(400, 'INVALID_TERMS');
            const queued = performance.now();
            const client = await this.app.connect();
            elapsed(t, 'connect', queued);
            const started = performance.now();
            try {
                // The DB function audits, locks, checks access, and verifies the digest
                // in a single transaction. Fetch original columns with native pg types.
                const { rows } = await client.query('SELECT f.meta,f.route_ms,(f.item).*,f.ptr AS c,f.width AS span FROM term_search($1,$2,$3,$4) f', [x.project, x.topic, terms, x.limit]);
                const libraries = rows[0].meta;
                const hits = rows.slice(1).map(({ meta, route_ms, ...row }) => ({
                    ...verify(row), score: 1 / (1 + row.span), channels: ['allTerms'],
                }));
                t.candidates = hits.length;
                elapsed(t, 'retrieval', started);
                measureFrame(t, t.retrieval, rows[0].route_ms);
                return { libraries, hits, semantic: false, admission: undefined };
            }
            catch (error) {
                if (error.code === 'P9001')
                    throw new Fault(503, 'INTEGRITY');
                throw error;
            }
            finally {
                client.release();
            }
        }
        const profile = x.op === 'context' || x.op === 'search' ? this.policies.find(p => p.project === x.project) : undefined;
        // A legacy workspace has no channel for mandatory system instructions.
        // Never return it for a project that explicitly requires pinned rules.
        if (x.op === 'context' && profile?.requireRules && !x.delivery)
            throw new Fault(400, 'REQUIRED_DELIVERY');
        const resolvedSearch = x.op === 'search' && !x.mode && profile?.aliases
            ? resolveQuestion(x.query, [], profile.aliases) : undefined;
        if (x.op === 'context' && x.opaqueExchange && (!x.delivery || x.lookup || x.needs?.length || x.supplied?.length))
            throw new Fault(400, 'INVALID_DELIVERY');
        const plan = x.op === 'context' ? planHistory(x.opaqueExchange ? { ...x, delivery: { history: 'none' } } : x, profile?.aliases) : undefined;
        const early = x.op === 'search' || x.op === 'context' || x.op === 'archive' || x.op === 'historyPlan' ? x.op : undefined;
        // With no service pins and only one history search, let the locked router
        // enforce both partition names in the candidate statement itself.
        const policy = x.op === 'context' && x.delivery
            ? profile
            : undefined;
        const historyOnly = !!activeCache.getStore() &&
            x.op === 'context' &&
            !x.historyReceipt && !x.toolReceipt &&
            x.delivery?.history === 'search' &&
            !!x.task &&
            !x.shared &&
            !x.lookup &&
            !x.needs?.length &&
            !policy?.rules.length &&
            !policy?.tools.length &&
            !policy?.knowledgeLibraries.length &&
            !policy?.requireRules;
        // No protected reads, projections, shared context or service pins.
        // The workspace and validation below remain identical. Its two audit
        // entries commit atomically in the only SQL statement on this path.
        const auditOnly = historyOnly && plan?.skip === true &&
            (plan.reason === 'standalone' || plan.reason === 'current');
        const batch = !!activeCache.getStore() &&
            !(x.op === 'context' && (x.historyReceipt || x.toolReceipt)) &&
            !plan?.skip && resolvedSearch !== null &&
            ((x.op === 'search' && !x.mode && !(x.topic && identifier.test(x.query))) || (x.op === 'context' && !x.lookup && (!x.delivery || historyOnly)));
        const prefixBatch = x.op === 'context' && x.task && x.delivery?.history === 'none' &&
            !x.historyReceipt && !x.toolReceipt && !x.shared && !x.lookup &&
            !x.needs?.length && !this.advisor && !batch && !auditOnly &&
            (policy?.rules.length || policy?.tools.length || policy?.requireRules)
            ? { project: x.project, topic: x.topic, task: x.task } : undefined;
        return transaction(this.app, async (c, lockedRoutes) => {
            if (!early)
                await audit(c, x.op);
            switch (x.op) {
                case 'endTask': {
                    const l = parseId('library', x.library);
                    const actor = mandatory((await c.query("SELECT session_user AS actor FROM routed($1,NULL,true,true) WHERE l=$2 AND allowed(l,'write')", [x.project, l])).rows[0]).actor;
                    const key = digest(JSON.stringify([actor, x.project, x.task]));
                    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [key]);
                    // Invalidate outstanding projection receipts. Keep a high-water generation so
                    // a future task with the same identifier cannot reuse an old receipt.
                    const changed = await c.query("UPDATE history_state SET generation=generation+1,state=jsonb_build_object('rows','[]'::jsonb,'ended',true) WHERE who=session_user AND l=$1 AND task=$2 AND generation=$3 AND state->>'ended' IS DISTINCT FROM 'true'", [l, key, x.generation]);
                    if (changed.rowCount !== 1)
                        throw new Fault(409, 'STALE_TASK');
                    await trace(c, x.project, x.task, { stage: 'endTask', library: l, generation: x.generation });
                    forgetHistoryFeatures();
                    return { ended: true, originalsRetained: true };
                }
                case 'toolWindow': {
                    const view = await projectTools(c, x);
                    if (!view)
                        return fail('TOOL_INVALIDATED');
                    await trace(c, x.project, x.task, { stage: 'toolWindow', rows: view.rows.map(({ proof, fold }) => ({ ...proof, folded: !!fold })) });
                    return view;
                }
                case 'restoreWindow': {
                    const result = await readWindow(c, x, (status, msg) => { throw new Fault(status, msg); });
                    await trace(c, x.project, x.task, { stage: 'restoreWindow', generation: result.generation, used: result.used, records: result.rows.map((r) => r.record) });
                    return result;
                }
                case 'historyPlan': {
                    // routed() has already locked every selected library until commit.
                    // A warm projection never needs the storage coordinates.
                    const pins = x.delivery && this.policies.find(p => p.project === x.project);
                    const prefix = x.delivery && pins && (pins.rules.length || pins.tools.length || pins.requireRules)
                        ? await preparePrefix(c, { project: x.project, task: x.task, delivery: x.delivery }, pins, verify) : undefined;
                    if (prefix === null)
                        throw new Fault(422, 'REQUIRED_OVER_BUDGET');
                    const stable = prefix?.cost ?? 0;
                    const available = x.available === undefined ? undefined : Math.max(0, x.available - stable);
                    const plan = await projectHistory(c, { ...x, available }, items => saveHistory(c, x.library, items), (status, message) => { throw new Fault(status, message); });
                    if ('transfer' in plan && plan.transfer) {
                        const { rows, internalKey, transfer, ...summary } = plan;
                        const key = digest(JSON.stringify([x.project, x.task]));
                        const auditResult = await c.query(`
                INSERT INTO audit(action,subject)
                SELECT $1,($2::jsonb||jsonb_build_object('rows',h.state->'rows'))::text
                FROM history_state h WHERE h.who=session_user AND h.l=$3 AND h.generation=$4 AND h.task=$5`, ['task:' + key, JSON.stringify({ ...summary, transfer: { ...transfer, token: undefined }, stable, available, library: x.library }), x.library, plan.generation, internalKey]);
                        if (auditResult.rowCount !== 1)
                            throw new Fault(409, 'STALE_HISTORY_FRAME');
                        // Scores and feedback are audited, not transmitted to hosts.
                        // Never expose any mutable part of the reusable decision.
                        const modified = transfer.changed.map(i => rows[i]);
                        const changed = modified.concat(rows.slice(transfer.total - transfer.checked)).map(r => ({
                            record: r.record, version: r.version, source: r.source, digest: r.digest, role: r.role,
                            level: r.level, derived: r.derived, reason: r.reason, text: r.text,
                            encoding: r.encoding ? { ...r.encoding } : undefined
                        }));
                        return { ...summary, transfer, rows: changed };
                    }
                    await trace(c, x.project, x.task, { ...plan, stable, available, library: x.library, rows: plan.rows.map(({ text, ...metadata }) => metadata) });
                    return plan;
                }
                case 'save':
                    if (x.source.startsWith('pcre-archive/'))
                        throw new Fault(400, 'RESERVED_SOURCE');
                    return save(c, x);
                case 'outcome':
                    await trace(c, x.project, x.task, { stage: x.stage, status: x.status, source: 'host-report' });
                    return { recorded: true };
                case 'archive':
                case 'resume': {
                    const l = parseId('library', x.library);
                    await lock(c, l);
                    const lib = mandatory((await c.query("SELECT l,h,p,session_user AS actor FROM library WHERE l=$1 AND project=$2 AND state='ready' AND allowed(l,'read') AND (NOT $3::boolean OR allowed(l,'write'))", [l, x.project, x.op === 'archive'])).rows[0]);
                    const source = 'pcre-archive/' + x.role + '/' + digest(JSON.stringify([lib.actor, x.project, x.task]));
                    if (x.op === 'archive') {
                        if (x.role !== 'tool' && x.body.length > 32768)
                            throw new Fault(400, 'INVALID_ARCHIVE');
                        const stored = await saveLocked(c, { op: 'save', library: l, event: digest(source + '/' + x.event), body: x.body, source, links: [], parent: x.parent }, lib);
                        const row = await lockedOriginal(c, stored.record, l);
                        if (row.body !== x.body || row.origin !== source)
                            throw new Fault(503, 'ARCHIVE_MISMATCH');
                        await trace(c, x.project, x.task, { stage: 'archive', role: x.role, record: row.r, version: row.v, replayed: stored.replayed, verified: true });
                        return { ...stored, version: row.v, digest: row.digest, verified: true, ...(x.role === 'tool' ? { source: row.s } : {}) };
                    }
                    const rows = (await c.query("SELECT o.* FROM original o WHERE o.l=$1 AND o.origin=$2 AND allowed(o.l,'retrieve') AND allowed(o.l,'inject') AND current_history_record(o.r) ORDER BY o.created DESC,o.r LIMIT $3", [l, source, x.limit])).rows.map(verify);
                    if (!await historyIntact(c, l, rows.map(r => r.r)))
                        throw new Fault(409, 'HISTORY_CHUNKS');
                    await noteHistoryRead(c, x.project, x.task, rows, lib.actor);
                    await trace(c, x.project, x.task, { stage: 'resume', role: x.role, records: rows.map(r => r.r) });
                    return { rows };
                }
                case 'libraries':
                    return routes(c, x);
                case 'search':
                    if (resolvedSearch === null)
                        return { libraries: [], hits: [], semantic: false, reason: 'ambiguous' };
                    return search(c, resolvedSearch ? { ...x, query: resolvedSearch } : x, this.embed, t, undefined, batch);
                case 'delete':
                case 'restore': {
                    const l = parseId('library', x.library);
                    await lock(c, l);
                    const r = parseId('record', x.record);
                    if (!(await c.query('SELECT toggle_record($1,$2,$3) AS ok', [r, x.op === 'delete', l]))
                        .rows[0].ok)
                        fail();
                    return { record: r, deleted: x.op === 'delete' };
                }
                case 'compress': {
                    const row = await original(c, x.record);
                    if (row.origin.startsWith('pcre-archive/'))
                        fail();
                    if (!(await c.query("SELECT allowed($1,'compress') as ok", [row.l])).rows[0].ok)
                        throw new Fault(403, 'COMPRESS_DENIED');
                    const packed = compress(row.body, x.query, x.level);
                    await c.query('INSERT INTO compression_log(r,method,digest,tokens) VALUES($1,$2,$3,$4)', [row.r, packed.method, packed.hash, packed.used]);
                    return { ...packed, record: row.r, source: row.s, version: row.v };
                }
                case 'context': {
                    if (x.historyReceipt && (!x.task || !x.delivery || x.delivery.history === 'none' ||
                        !await confirmHistory(c, x.project, x.task, x.historyReceipt)))
                        fail('HISTORY_INVALIDATED');
                    if (x.lookup && (x.needs?.length || x.current.trim() !== x.query))
                        throw new Fault(400, 'SINGLE_LOOKUP_REQUIRED');
                    const counts = x.lookup ? {} : undefined;
                    if (x.delivery &&
                        (!x.task ||
                            x.shared ||
                            (x.delivery.history === 'none' && (x.lookup || x.needs?.length))))
                        throw new Fault(400, 'INVALID_DELIVERY');
                    const advice = await advise(this.advisor, x.query, plan.skip, this.advisorTimeout);
                    const preparing = performance.now();
                    const prefix = x.delivery &&
                        (historyOnly ||
                            (x.delivery.history === 'none' && !policy?.rules.length && !policy?.tools.length && !policy?.requireRules))
                        ? {
                            stable: { system: '', tools: [] },
                            key: null,
                            order: x.delivery.order,
                            cost: 0,
                            charged: {},
                            history: undefined,
                        }
                        : x.delivery
                            ? await preparePrefix(c, { project: x.project, topic: x.topic, task: x.task, delivery: x.delivery, namedEvidence: !!plan?.field && !x.needs?.length && !x.lookup }, policy, verify, lockedRoutes)
                            : undefined;
                    if (prefix === null)
                        throw new Fault(422, 'REQUIRED_OVER_BUDGET');
                    if (x.toolReceipt && (!x.task || !prefix || x.toolReceipt.rows.some(r => !prefix.stable.tools.some(t => t.name === r.name)) ||
                        !await confirmTools(c, x.project, x.task, x.toolReceipt)))
                        fail('TOOL_INVALIDATED');
                    if (prefix)
                        elapsed(t, 'retrieval', preparing);
                    const skip = plan.skip || prefix?.history?.length === 0;
                    let searches = Number(!skip);
                    const result = skip
                        ? { hits: [], libraries: [], admission: undefined }
                        : await search(c, plan?.query ? { ...x, query: plan.query } : x, this.embed, t, counts, batch, prefix?.history, historyOnly, plan?.field);
                    for (const gap of skip || result.admission?.kind === 'conflict'
                        ? []
                        : (x.needs ?? [])) {
                        if (result.hits.some((row) => row.body.includes(gap)))
                            continue;
                        searches++;
                        const more = await search(c, { ...x, query: gap }, this.embed, t, undefined, false, prefix?.history);
                        for (const hit of more.hits)
                            if (!result.hits.some((r) => r.digest === hit.digest))
                                result.hits.push(hit);
                    }
                    const verifying = performance.now();
                    const checked = x.lookup
                        ? await verifyLookup(c, x.lookup, x.query, result.libraries.map((lib) => lib.l), result.hits.map((row) => row.r), verify)
                        : null;
                    if (checked) {
                        const span = performance.now() - verifying;
                        t.verification = span;
                        t.retrieval = (t.retrieval ?? 0) + span;
                        Object.assign(checked.counts, counts);
                        const aud = performance.now();
                        await audit(c, 'lookup', JSON.stringify(checked.counts));
                        elapsed(t, 'auditLookup', aud);
                    }
                    const assembled = performance.now();
                    const pack = (rows) => workspace(prefix ? { ...x, overhead: x.overhead + prefix.cost } : x, rows, result.libraries, (hit) => this.monitor.tokenCache(hit));
                    let ws = pack(checked?.matches ?? result.hits);
                    if (!ws)
                        throw new Fault(422, 'REQUIRED_OVER_BUDGET');
                    // Do not send a dangling link or a lossy excerpt as complete evidence.
                    if (result.admission &&
                        result.hits.some((row) => !ws.output.parts.some((p) => p.record === row.r && p.text === row.body))) {
                        result.admission.kind = 'budget';
                        ws = pack([]);
                    }
                    const evidence = checked
                        ? renderLookup(checked, ws.output.parts, ws.output.usage.available, x.evidenceBudget)
                        : null;
                    if (evidence?.state === 'budget')
                        ws = pack([]);
                    elapsed(t, 'assemble', assembled);
                    for (const item of ws.compressed)
                        await c.query('INSERT INTO compression_log(r,method,digest,tokens) VALUES($1,$2,$3,$4)', [item.record, item.method, item.hash, item.used]);
                    const reason = !plan.skip && skip ? 'no-route' : plan.reason;
                    const taskTrace = {
                        stage: 'context', intent: x.lookup ? 'lookup' : plan?.field ? 'field' : 'general',
                        historyReceipt: x.historyReceipt, toolReceipt: x.toolReceipt,
                        reason, covered: plan?.covered?.length ?? 0, searches,
                        candidates: t.candidates ?? 0, checked: result.admission?.checked ?? checked?.counts.originalsRead ?? result.hits.length,
                        admission: evidence?.state ?? result.admission?.kind ?? (skip ? 'skipped' : 'general'),
                        records: ws.output.parts.filter(p => p.record).map(p => ({ record: p.record, version: p.version, source: p.source, compression: p.compression })),
                        conflicts: result.admission?.conflicts?.length ?? ws.output.conflicts.length,
                        window: x.window, reserve: x.reserve, overhead: x.overhead, stable: prefix?.cost ?? 0,
                        evidenceTokens: ws.output.usage.evidenceTokens, omitted: ws.output.omitted.length,
                        advisor: advice,
                    };
                    if (auditOnly) {
                        if (searches || ws.compressed.length || !x.task)
                            throw new Fault(500, 'INVALID_LIGHT_ROUTE');
                        await c.query("INSERT INTO audit(action,subject) VALUES('context',NULL),($1,$2)", ['task:' + digest(JSON.stringify([x.project, x.task])), JSON.stringify(taskTrace)]);
                    }
                    else if (prefixBatch)
                        prefixBatch.trace = taskTrace;
                    else if (x.task)
                        await trace(c, x.project, x.task, taskTrace);
                    return {
                        ...ws.output,
                        ...(x.task ? { trace: taskTrace } : {}),
                        historyDecision: {
                            reason,
                            searches,
                            covered: plan?.covered,
                            ...(plan?.clarification ? { clarification: plan.clarification } : {}),
                        },
                        ...(plan?.reason === 'current' || plan?.reason === 'standalone' ? { gaps: [] } : {}),
                        ...(result.admission?.missing && !x.needs?.length
                            ? {
                                conflicts: result.admission.conflicts,
                                gaps: result.admission.kind === 'budget'
                                    ? result.admission.requested
                                    : result.admission.missing,
                            }
                            : {}),
                        ...(prefix
                            ? {
                                prefix: prefix.key,
                                delivery: {
                                    order: prefix.order,
                                    stable: prefix.stable,
                                    dynamic: {
                                        current: x.current,
                                        references: ws.output.parts.filter((p) => p.record),
                                    },
                                    history: x.delivery.history,
                                    stableTokens: prefix.cost,
                                },
                                usage: {
                                    ...ws.output.usage,
                                    available: x.window - x.reserve - x.overhead,
                                    used: ws.output.usage.used + prefix.cost,
                                    partitions: { ...prefix.charged, ...ws.output.usage.partitions },
                                },
                            }
                            : {}),
                        libraries: result.libraries,
                        ...(result.admission ? { admission: result.admission } : {}),
                        ...(evidence ? { evidence, gaps: evidence.state === 'ready' ? [] : [x.query] } : {}),
                    };
                }
            }
        }, early, t, batch, auditOnly, prefixBatch);
    }
    async importLegacy(library, records) {
        return transaction(this.app, async (c) => {
            const ids = [];
            for (const row of records) {
                if (digest(body.max(32768).parse(row.text)) !== row.digest)
                    throw new Fault(422, 'LEGACY_DIGEST');
                const key = parseId('record', row.id);
                ids.push(await save(c, { op: 'save', event: key, body: row.text, links: [], source: 'beta/' + key, library }, key));
            }
            await audit(c, 'import', library);
            return ids;
        });
    }
}
export async function manage(pool, input) {
    const x = admin.parse(input);
    return transaction(pool, async (c) => {
        const required = ['partition', 'move', 'rollback'].includes(x.op)
            ? 'pcre_manage_partition'
            : 'pcre_manage_policy';
        const ok = (await c.query("SELECT pg_has_role(session_user,$1::name,'member') AS ok", [required])).rows[0].ok;
        if (!ok)
            throw new Fault(403, 'CONTROL_DENIED');
        if (x.op === 'historyPolicy') {
            const result = await historyPolicy(c, x);
            if (!result)
                throw new Fault(409, 'HISTORY_REVISION');
            if (x.settings || x.rollback !== undefined)
                await audit(c, x.op, JSON.stringify(x));
            return result;
        }
        if (x.op === 'trace') {
            const key = 'task:' + digest(JSON.stringify([x.project, x.task]));
            const rows = (await c.query('SELECT a.n,a.at,a.subject FROM audit a JOIN principal i ON i.login=a.who JOIN harness h ON h.h=i.h WHERE h.name=$1 AND a.who=$2 AND a.action=$3 AND a.n>$4 ORDER BY a.n LIMIT 200', [x.harness, x.login, key, x.after])).rows;
            return { rows: rows.map(({ n, at, subject }) => ({ n, at, ...JSON.parse(subject) })) };
        }
        await audit(c, x.op, JSON.stringify(x));
        if (x.op === 'harness' ||
            x.op === 'history' ||
            x.op === 'partition' ||
            x.op === 'rollback' ||
            x.op === 'move' ||
            x.op === 'inventory')
            return govern(c, x);
        if (x.op === 'create') {
            const l = id('library');
            return mandatory((await c.query('INSERT INTO library(l,h,p,project,topic) SELECT $1,h,p,$2,$3 FROM harness JOIN partition USING(h) WHERE harness.name=$4 AND partition.name=$5 RETURNING *', [l, x.project, x.topic, x.harness, x.partition])).rows[0]);
        }
        const l = parseId('library', x.library);
        await lock(c, l, true);
        if (x.op === 'rebuild') {
            mandatory((await c.query("UPDATE library SET state='building' WHERE l=$1 RETURNING l", [l])).rows[0]);
            const previous = await c.query('DELETE FROM chunk WHERE l=$1 RETURNING c,r,position', [l]);
            const stable = new Map();
            for (const { r, position, c: chunk } of previous.rows) {
                if (!stable.has(r))
                    stable.set(r, new Map());
                stable.get(r).set(position, chunk);
            }
            for (const row of (await c.query('SELECT * FROM original WHERE l=$1', [l])).rows)
                await index(c, verify(row), stable.get(row.r));
            return (await c.query("UPDATE library SET state='ready',generation=generation+1 WHERE l=$1 RETURNING generation", [l])).rows[0];
        }
        if (x.op === 'revoke') {
            await c.query('DELETE FROM access_rule WHERE login=$1 AND l=$2', [x.login, l]);
            return { revoked: true };
        }
        return mandatory((await c.query('INSERT INTO access_rule SELECT login,l,$3,$4 FROM principal JOIN library USING(h) WHERE login=$1 AND l=$2 ON CONFLICT(login,l) DO UPDATE SET role=EXCLUDED.role,actions=EXCLUDED.actions RETURNING login,l,role,actions', [x.login, l, x.role, x.actions])).rows[0]);
    });
}
