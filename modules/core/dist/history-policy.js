import { discardSnapshot, remember, snapshot, validateSet } from './history-frame.js';
import { deliverySchema } from './prefix.js';
import { activeCache } from './cache.js';
import { z } from 'zod';
import { scope } from './identities.js';
import { digest } from './retrieval.js';
import { tokens } from './workspace.js';
import { foldParagraphs, historyIntact, repeatSuffix, restoreSuffix } from './history-integrity.js';
export const historySQL = `
CREATE TABLE history_rule(p text REFERENCES partition, revision int, settings jsonb NOT NULL, PRIMARY KEY(p,revision));
GRANT SELECT,INSERT ON history_rule TO pcre_management;
CREATE FUNCTION history_settings(lib text) RETURNS TABLE(revision int,settings jsonb)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT r.revision,r.settings FROM history_rule r JOIN library b ON b.p=r.p
 WHERE b.l=lib AND allowed(lib,'read') ORDER BY r.revision DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION history_settings(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION history_settings(text) TO pcre_app;
CREATE TABLE history_state(who name DEFAULT session_user,l text REFERENCES library,task text,
 generation int NOT NULL, state jsonb NOT NULL,PRIMARY KEY(who,l,task));
ALTER TABLE history_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE history_state FORCE ROW LEVEL SECURITY;
CREATE POLICY own_history ON history_state TO pcre_app USING (who=session_user AND allowed(l,'read') AND allowed(l,'retrieve') AND allowed(l,'inject') AND allowed(l,'write'));
GRANT SELECT,INSERT,UPDATE ON history_state TO pcre_app;
CREATE INDEX task_audit ON audit(who,action,n);
`;
const weight = z.int().min(0).max(100);
const settings = z.strictObject({
    high: z.int().min(2).max(1000000).nullable().default(null),
    lowPercent: z.int().min(1).max(99).default(65),
    hot: z.int().min(1).max(100).default(4),
    batch: z.int().min(1).max(128).default(16),
    level: z.int().min(1).max(2).default(2),
    relevance: weight.default(45), importance: weight.default(30), dependency: weight.default(25),
    frequency: weight.default(12), recency: weight.default(10), redundancy: weight.default(20),
});
export const ruleCommand = z.strictObject({ op: z.literal('historyPolicy'), harness: scope,
    expected: z.int().nonnegative().optional(), settings: settings.optional(), rollback: z.int().nonnegative().optional() });
export async function policy(c, x) {
    const row = (await c.query("SELECT p,threshold,cap FROM partition JOIN harness USING(h) WHERE harness.name=$1 AND partition.name='history' FOR UPDATE OF partition", [x.harness])).rows[0];
    if (!row)
        throw Error('HISTORY_PARTITION');
    const versions = (await c.query('SELECT revision,settings FROM history_rule WHERE p=$1 ORDER BY revision DESC', [row.p])).rows;
    versions.push({ revision: 0, settings: settings.parse({}) });
    const latest = versions[0];
    if (x.settings !== undefined || x.rollback !== undefined) {
        if (x.expected !== latest.revision || (x.settings !== undefined && x.rollback !== undefined))
            return null;
        const next = x.settings ?? versions.find(v => v.revision === x.rollback)?.settings;
        if (!next)
            return null;
        const rev = latest.revision + 1;
        await c.query('INSERT INTO history_rule VALUES($1,$2,$3)', [row.p, rev, next]);
        versions.unshift({ revision: rev, settings: next });
    }
    return { ...row, ...versions[0], versions };
}
const item = z.strictObject({ event: scope, role: z.enum(['user', 'assistant', 'tool', 'checkpoint']),
    dependsOn: z.array(scope).max(32).default([]), importance: z.number().min(0).max(1).default(0),
    pending: z.boolean().default(false),
    body: z.string().min(1).max(32768).refine(s => !!s.trim() && !s.includes('\0') && Buffer.from(s).toString() === s) });
export const planCommand = z.strictObject({ op: z.literal('historyPlan'), task: scope, library: scope, project: scope,
    query: z.string().trim().min(1).max(256), items: z.array(item).max(512),
    incremental: z.literal(true).optional(), expectedGeneration: z.int().positive().optional(),
    base: z.strictObject({ token: z.uuid(), generation: z.int().positive(), count: z.int().min(1).max(512) }).optional(),
    current: z.string().max(32768).optional(), supplied: z.array(z.string().max(32768)).max(8).refine(rows => rows.reduce((n, s) => n + s.length, 0) <= 32768).default([]),
    delivery: deliverySchema.optional(),
    available: z.int().min(0).max(1000000).optional(),
    recall: z.array(scope).max(32).default([]), pinnedTokens: z.int().nonnegative().max(1000000).default(0) });
// Only closed, non-operative forms can lose text. A label alone never makes arbitrary content safe.
const social = /^(?:(?:早上好|下午好|晚上好|大家好|您好|你好|辛苦了|谢谢(?:大家|你们|您|你)?|非常感谢|感谢大家|回头见|再见|祝大家工作顺利|祝大家周末愉快|祝您生活愉快|多谢|hello|thanks|good morning|thank you)[，。！？、!,. \n]*)+$/iu;
const hard = /[\p{N}]|批准|授权|版本|权限|确认|拒绝|否|未|不|无|禁止|必须|仅|约束|来源|引用|同意|允许|待办|待定|尚待|因|依赖|因此|之前|之后|前提|待处理|approve|pending|never|must|not/iu;
const dependency = /因|依赖|因此|前提|待办|待定|未完成|尚待|待处理|pending|depends/iu;
const terms = (s) => new Set(Array.from(s.toLowerCase().matchAll(/(?=([\p{Script=Han}]{2}))|([a-z0-9]{3,})/gu), m => m[1] ?? m[2]));
const frames = new WeakMap();
function featureFrame(scope) {
    const cache = activeCache.getStore();
    if (!cache)
        return;
    const prior = frames.get(cache);
    if (prior?.scope === scope && prior.expires > Date.now())
        return prior;
    clearTimeout(prior?.timer);
    const frame = { scope, size: 0, values: new Map(), expires: Date.now() + 60000 };
    frames.set(cache, frame);
    frame.timer = setTimeout(() => { if (frames.get(cache) === frame)
        frames.delete(cache); }, 60000).unref();
    return frame;
}
export function forgetHistoryFeatures() {
    discardSnapshot();
    const cache = activeCache.getStore();
    if (cache) {
        clearTimeout(frames.get(cache)?.timer);
        frames.delete(cache);
    }
}
export async function projectHistory(c, x, save, reject) {
    if ((!x.base && !x.items.length) || (x.base && !x.incremental) || (x.base?.count ?? 0) + x.items.length > 512)
        return reject(400, 'INVALID_HISTORY_FRAME');
    const l = x.library;
    const routes = (await c.query("SELECT *,session_user AS actor FROM routed($1,NULL,true,true) WHERE allowed(l,'write')", [x.project])).rows;
    const lib = routes.find(r => r.l === l);
    if (!lib)
        return reject(404, 'HISTORY_UNAVAILABLE');
    const key = digest(JSON.stringify([lib.actor, x.project, x.task]));
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [key]);
    const scope = JSON.stringify([key, l]);
    const base = x.base ? snapshot(scope) : undefined;
    if (x.base && !base)
        return reject(409, 'FRAME_EXPIRED');
    if (x.base && base && (base.token !== x.base.token || base.generation !== x.base.generation || base.items.length !== x.base.count))
        return reject(409, 'STALE_HISTORY_FRAME');
    const peers = routes.filter(r => r.assigned === lib.assigned && r.l !== l).map(r => r.l);
    // One fresh snapshot after both locks. Count only local rows, never an
    // already aggregated total. The scalar subqueries may each return NULL.
    const { rule, prior: storedPrior, siblings } = (await c.query(`
   SELECT (SELECT row_to_json(r) FROM history_settings($1) r) AS rule,
     (SELECT json_build_object('generation',h.generation,'state',CASE WHEN (h.xmin::text||':'||h.ctid::text)=$5 THEN NULL ELSE h.state END)
       FROM history_state h WHERE h.l=$1 AND h.task=$2 AND h.who=session_user) AS prior,
     ARRAY(SELECT json_build_object('rows',json_build_array(json_build_object('used',
       (SELECT coalesce(sum((item->>'used')::bigint),0)
        FROM jsonb_array_elements(s.state->'rows') item)))) FROM history_state s
       WHERE s.who=session_user AND s.l=ANY($3::text[]) AND s.task=$2
       AND s.state->>'partition'=$4) AS siblings`, [l, key, peers, lib.assigned, base?.stamp ?? null])).rows[0];
    if (x.expectedGeneration !== undefined && storedPrior?.generation !== x.expectedGeneration)
        return reject(409, 'STALE_HISTORY_FRAME');
    if (base && storedPrior?.generation !== base.generation)
        return reject(409, 'STALE_HISTORY_FRAME');
    const prior = base && storedPrior.state === null ? { generation: base.generation, state: base.state } : storedPrior;
    const siblingTokens = siblings.reduce((sum, row) => sum + row.rows.reduce((n, r) => n + r.used, 0), 0);
    const added = x.items.map(m => {
        const source = 'pcre-archive/' + m.role + '/' + key;
        return { ...m, source, event: digest(source + '/' + m.event) };
    });
    // Only Core-owned, already checked events can be reused. A delta must
    // still be unique both internally and against the complete prior frame.
    const same = base && !added.length;
    const inputs = base ? (same ? base.inputs : [...base.inputs, ...added]) : added;
    if (base)
        x = { ...x, items: same ? base.items : [...base.items, ...x.items] };
    const events = added.map(m => m.event);
    if (events.length && (new Set(events).size !== events.length || events.some(e => base?.originals.has(e))))
        return reject(409, 'DUPLICATE_EVENT');
    const byEvent = new Map(added.map(m => [m.event, m.body]));
    const load = async () => {
        const { rows } = await c.query("SELECT o.r,o.s,o.v,o.event,o.origin,o.created,o.created::text AS \"createdStamp\",o.digest,CASE WHEN $3::boolean THEN NULL ELSE encode(sha256(convert_to(o.body,'UTF8')),'hex') END AS verified_hash FROM original o WHERE o.l=$1 AND o.event=ANY($2::text[]) AND o.valid_from<=now() AND (o.valid_until IS NULL OR o.valid_until>now()) AND o.r NOT IN (SELECT superseded_records(ARRAY[$1::text]))", [l, events, !!x.incremental]);
        // For a frame validateSet does this in the same snapshot as the block check.
        // Compare both the current PG bytes and the submitted bytes to the
        // immutable digest. Never trust the stored digest by itself.
        return new Map(rows.map(row => {
            if (!x.incremental && row.verified_hash !== row.digest)
                return reject(409, 'HISTORY_INTEGRITY');
            return [row.event, { ...row, body: byEvent.get(row.event) }];
        }));
    };
    let originals = same ? base.originals : await load();
    if (!same && originals.size !== events.length) {
        await save(added.filter(m => !originals.has(m.event)));
        originals = await load();
    }
    if (base && !same)
        for (const [event, row] of base.originals)
            originals.set(event, row);
    if (originals.size !== inputs.length)
        return reject(409, 'HISTORY_INTEGRITY');
    let seal;
    if (x.incremental) {
        seal = await validateSet(c, l, inputs.map(m => originals.get(m.event)), base);
        if (!seal)
            return reject(409, 'HISTORY_CHUNKS');
    }
    else if (!await historyIntact(c, l, [...originals.values()].map(o => o.r)))
        return reject(409, 'HISTORY_CHUNKS');
    const frame = featureFrame(JSON.stringify([key, l, lib.assigned, lib.revision, lib.can_compress, rule?.revision]));
    const state = decideHistory(x, lib, rule, prior, inputs, originals, reject, siblingTokens, Date.now(), frame, base?.items.length);
    const { generation, featuresComputed, ...stable } = state;
    // The generation column is authoritative. On identical decisions advance
    // it without rewriting the JSONB. Persist all feedback and policy changes.
    const payload = { ...stable, rows: state.rows.map(({ text, ...metadata }) => metadata) };
    const serialized = x.incremental ? JSON.stringify(payload) : '';
    const unchanged = base && storedPrior.state === null && base.serialized === serialized;
    const write = unchanged
        ? await c.query("UPDATE history_state SET generation=$3 WHERE l=$1 AND task=$2 AND who=session_user AND generation=$4 RETURNING xmin::text||':'||ctid::text AS stamp", [l, key, generation, base.generation])
        : await c.query("INSERT INTO history_state(l,task,generation,state) VALUES($1,$2,$3,$4) ON CONFLICT(who,l,task) DO UPDATE SET generation=excluded.generation,state=excluded.state RETURNING xmin::text||':'||ctid::text AS stamp", [l, key, generation, x.incremental ? payload : { ...payload, generation, featuresComputed }]);
    if (seal) {
        const stamp = write.rows[0]?.stamp;
        if (!stamp)
            return reject(409, 'STALE_HISTORY_FRAME');
        const token = remember({ scope, stamp, seal, serialized, generation, items: x.items, inputs, originals, state: payload, rows: state.rows });
        // The first changed record ends the byte prefix. Later unchanged rows
        // remain independently reusable in their original positions.
        const changed = [];
        for (let i = 0; i < (base?.rows.length ?? 0); i++) {
            const a = base.rows[i], b = state.rows[i];
            if (a.record !== b.record || a.version !== b.version || a.source !== b.source || a.derived !== b.derived || a.level !== b.level)
                changed.push(i);
        }
        const keep = changed[0] ?? base?.rows.length ?? 0;
        return { ...state, internalKey: key, transfer: { token, keep, changed, total: inputs.length, checked: added.length, stateWrite: unchanged ? 'generation' : 'full' } };
    }
    return state;
}
// Schedule verified originals. Authorization and persistence share the caller's transaction.
export function decideHistory(x, lib, rule, prior, inputs, originals, reject, siblingTokens = 0, now = Date.now(), frame, verifiedCount = 0) {
    let computed = 0;
    const cfg = settings.parse(rule?.settings ?? {});
    // Trigger early on a model-bound dispatch. The operator partition limit
    // remains an independent ceiling. Reserve the non-history envelope first.
    const dispatchHigh = x.delivery && x.available !== undefined
        ? siblingTokens + x.pinnedTokens + Math.floor(Math.max(0, x.available - x.pinnedTokens) * 0.85) : Infinity;
    const high = Math.min(lib.cap, cfg.high ?? lib.threshold, dispatchHigh), low = Math.floor(high * cfg.lowPercent / 100);
    const priorRows = prior?.state.rows ?? [];
    const prev = new Map(priorRows.map(row => [row.record, row]));
    const current = x.current ?? x.query;
    const demand = terms([current, ...x.supplied].join('\n'));
    const dependents = new Set(x.items.flatMap(m => m.dependsOn));
    const known = new Set(x.items.map(m => m.event));
    const samePolicy = prior?.state.rule === (rule?.revision ?? 0) && prior?.state.revision === lib.revision;
    const seen = new Map();
    const rows = inputs.map((m, i) => {
        const o = originals.get(m.event);
        if (!o || o.origin !== m.source || o.body !== m.body || (i >= verifiedCount && digest(o.body) !== o.digest))
            return reject(409, 'HISTORY_INTEGRITY');
        const old = prev.get(o.r);
        const duplicate = seen.get(m.role + o.digest);
        seen.set(m.role + o.digest, i);
        const explicit = x.recall.includes(o.r);
        if (old && (old.version !== o.v || old.source !== o.s || old.digest !== o.digest))
            return reject(409, 'HISTORY_MAPPING');
        const requested = explicit || current.includes(o.r) || old?.readSincePlan === true || /原文|原话|逐字/u.test(current);
        const identity = JSON.stringify([o.r, o.v, o.s, o.digest]);
        let features = frame?.values.get(identity);
        if (!features) {
            computed++;
            features = { raw: tokens(o.body), words: terms(o.body), linked: dependency.test(o.body),
                hard: hard.test(o.body), social: social.test(o.body) };
            if (frame && frame.size + o.body.length <= 524288 && frame.values.size < 1024) {
                frame.size += o.body.length;
                frame.values.set(identity, features);
            }
        }
        const { raw, words } = features;
        let related = false;
        for (const t of words)
            if (demand.has(t)) {
                related = true;
                break;
            }
        const relevant = requested || related || /原文|原话|寒暄|问候|闲聊|致谢|逐字/u.test(current);
        const linked = features.linked || m.dependsOn.length > 0 || dependents.has(x.items[i].event);
        const pending = m.pending || m.dependsOn.some(id => !known.has(id));
        const protectedRole = m.role === 'tool' || m.role === 'checkpoint';
        const important = features.hard || protectedRole || m.importance === 1 || pending;
        // L1 keeps all literal numbers. Never fold a protected constraint, code,
        // pending item, dependency, or a native tool result.
        const folded = !protectedRole && !linked && !pending && m.importance < 1 && !features.social &&
            !hard.test(o.body.replace(/\p{N}/gu, '')) && !/[{}'"\\]|任务状态|限制|撤回|取消|建议|保留|风险|失败|错误|\b(?:no|only|cannot|version|todo|error|failed)\b/iu.test(o.body)
            ? repeatSuffix(o.body, o.r) : undefined;
        if (folded && restoreSuffix(folded.text, o.r, folded) !== o.body)
            return reject(409, 'HISTORY_ENCODING');
        const hot = i >= inputs.length - cfg.hot;
        const paragraphs = !folded && !hot && !important && !linked && !relevant && !/[{}`'"\\]|限制|撤回|取消|建议|保留|风险|失败|错误|禁止|拒绝|待办|任务状态|\b(?:no|only|cannot|version|todo|error|failed)\b/iu.test(o.body)
            ? foldParagraphs(o.body) : undefined;
        const reason = !lib.can_compress ? 'denied' : hot ? 'hot' : important && !folded ? 'protected' : linked ? 'dependency' :
            requested || relevant && !folded ? 'requested' : folded ? 'repeat' : paragraphs ? 'paragraphs' : !features.social ? 'unknown' : 'social';
        const recalled = Boolean(old?.level && reason === 'requested');
        const reads = (old?.reads ?? 0) + Number(recalled && !old?.readSincePlan);
        const ageHours = o.created ? Math.max(0, (now - o.created.getTime()) / 3600000) : 0;
        const factors = { relevance: Number(relevant) * cfg.relevance, importance: Math.max(m.importance, Number(important)) * cfg.importance,
            dependency: Number(linked) * cfg.dependency, frequency: Math.min(reads, 5) * cfg.frequency,
            recency: Math.round(cfg.recency / (1 + (inputs.length - 1 - i) / 8 + ageHours / 24)), redundancy: duplicate === undefined ? 0 : -cfg.redundancy };
        const score = Object.values(factors).reduce((a, b) => a + b, 0);
        const level = paragraphs || duplicate === undefined && !folded ? 2 : 1;
        const replacement = paragraphs ?? folded?.text ?? (level === 1 ? '[重复问候 #' + (duplicate + 1) + ']' : '[寒暄 #' + (i + 1) + ']');
        const candidate = (reason === 'social' || reason === 'repeat' || reason === 'paragraphs') && level <= cfg.level;
        const cost = candidate ? tokens(replacement) : raw;
        const eligible = candidate && cost < raw;
        const reuse = samePolicy && eligible && old?.level === level && old.derived === digest(replacement);
        return { record: o.r, version: o.v, source: o.s, digest: o.digest, role: m.role, reason, score, factors, reads, recalled, raw, eligible,
            dependencies: m.dependsOn, pending, encoding: folded ? { offset: folded.offset, count: folded.count, unitHash: folded.unitHash } : undefined,
            level: reuse ? level : 0, used: reuse ? cost : raw, option: level, replacement, cost };
    });
    if (x.recall.some(r => !rows.some(m => m.record === r)))
        return reject(404, 'HISTORY_MISSING');
    let active = x.pinnedTokens + rows.reduce((s, r) => s + r.used, 0);
    const target = Math.min(Math.max(0, low - siblingTokens), x.available ?? low);
    const before = active, triggered = active + siblingTokens >= high || (samePolicy && prior?.state.pending === true && active + siblingTokens > low) || active > (x.available ?? Infinity);
    let changed = 0;
    if (triggered)
        for (const row of rows.filter(r => r.eligible && !r.level).sort((a, b) => a.option - b.option || a.score - b.score)) {
            if (active <= target || changed >= cfg.batch)
                break;
            row.level = row.option;
            active -= row.raw - row.cost;
            row.used = row.cost;
            changed++;
        }
    const result = rows.map(({ option, cost, replacement, eligible, ...row }) => ({ ...row,
        derived: row.level ? digest(replacement) : row.digest, ...(row.level ? { text: replacement } : {}) }));
    const raw = x.pinnedTokens + rows.reduce((s, r) => s + r.raw, 0);
    const summary = { stage: 'historyPlan', generation: (prior?.generation ?? 0) + 1, partition: lib.assigned,
        rule: rule?.revision ?? 0, revision: lib.revision, high, low, raw, before, active, saved: raw - active, triggered, changed,
        pending: Boolean(triggered && active > target && rows.some(r => r.eligible && !r.level)),
        windowPressure: active > (x.available ?? Infinity), target,
        siblingTokens, partitionActive: active + siblingTokens, overBudget: active + siblingTokens > lib.cap, cold: rows.reduce((s, r) => s + (r.level ? r.raw : 0), 0),
        eligible: rows.reduce((s, r) => s + (r.eligible ? r.raw : 0), 0), recalled: rows.filter(r => r.recalled).length,
        prefixChanged: priorRows.some((o, i) => result[i]?.record !== o.record || result[i]?.derived !== o.derived) };
    // This manifest contains only immutable payload identity. Weight, age,
    // reads and generation can change without invalidating identical text.
    const frozen = digest(JSON.stringify(result.map(r => [r.record, r.version, r.source, r.role, r.derived])));
    return { ...summary, frozen, featuresComputed: computed, rows: result };
}
