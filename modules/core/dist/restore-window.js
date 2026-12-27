import { z } from 'zod';
import { scope } from './identities.js';
import { digest } from './retrieval.js';
import { snapshot, validateSet } from './history-frame.js';
import { historyIntact, noteHistoryRead } from './history-integrity.js';
import { tokens } from './workspace.js';
export const restoreWindow = z.strictObject({ op: z.literal('restoreWindow'), project: scope, library: scope, task: scope,
    budget: z.int().min(1).max(1000000), records: z.array(scope).min(1).max(512).optional() });
// Recover the last verified plain-text projection, in order, from original records.
// No SQL caller can use a stored mapping as proof of permission or of identity.
export async function readWindow(c, x, reject) {
    const l = x.library;
    const lib = (await c.query("SELECT *,session_user AS actor FROM routed($1,NULL,true,true) WHERE l=$2 AND allowed(l,'write')", [x.project, l])).rows[0];
    if (!lib)
        return reject(404, 'HISTORY_UNAVAILABLE');
    const key = digest(JSON.stringify([lib.actor, x.project, x.task]));
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [key]);
    const old = (await c.query('SELECT generation,state FROM history_state WHERE who=session_user AND l=$1 AND task=$2', [l, key])).rows[0];
    if (!old)
        return reject(404, 'HISTORY_MISSING');
    const requested = x.records && new Set(x.records);
    const refs = old.state.rows.filter((row) => !requested || requested.has(row.record));
    if (!refs.length || refs.length > 512 || requested && refs.length !== requested.size)
        return reject(404, 'HISTORY_MISSING');
    const ids = refs.map((r) => r.record);
    const original = (await c.query('SELECT * FROM original WHERE l=$1 AND r=ANY($2::text[])', [l, ids])).rows;
    if (!await historyIntact(c, l, ids))
        return reject(409, 'HISTORY_CHUNKS');
    const indexed = new Map(original.map(o => [o.r, o]));
    const rows = refs.map((ref) => {
        const o = indexed.get(ref.record);
        if (!o || o.v !== ref.version || o.s !== ref.source || o.digest !== ref.digest || digest(o.body) !== o.digest ||
            o.origin !== 'pcre-archive/' + ref.role + '/' + key)
            return reject(409, 'HISTORY_MAPPING');
        return { record: o.r, version: o.v, source: o.s, digest: o.digest, role: ref.role, body: o.body };
    });
    const used = tokens(JSON.stringify(rows));
    if (used > x.budget)
        return reject(422, 'RESTORE_WINDOW_EXCEEDED');
    await noteHistoryRead(c, x.project, x.task, original, lib.actor);
    return { generation: old.generation, rows, used };
}
export const historyReceipt = z.strictObject({
    library: scope, generation: z.int().positive(), mode: z.enum(['plan', 'restore'])
});
// A projection can race a revoke, policy update or successor between RPCs.
// Hold freshly routed library locks until the final context transaction commits.
export async function confirmHistory(c, project, task, receipt) {
    const { library, generation, mode } = receipt;
    const route = (await c.query("SELECT *,session_user AS actor FROM routed($1,NULL,true,true) WHERE l=$2 AND allowed(l,'write')", [project, library])).rows[0];
    if (!route)
        return false;
    const key = digest(JSON.stringify([route.actor, project, task]));
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))', [key]);
    const prior = mode === 'plan' ? snapshot(JSON.stringify([key, library])) : undefined;
    const cached = prior?.generation === generation ? prior : undefined;
    const row = (await c.query("SELECT CASE WHEN (xmin::text||':'||ctid::text)=$4 THEN NULL ELSE state END AS state" +
        (mode === 'plan' ? ', (SELECT revision FROM history_settings($1)) AS policy_revision' : '') +
        " FROM history_state WHERE who=session_user AND l=$1 AND task=$2 AND generation=$3", [library, key, generation, cached?.stamp ?? null])).rows[0];
    const reuse = cached && row?.state === null ? cached : undefined;
    if (reuse)
        row.state = reuse.state;
    if (!row || row.state.partition !== route.assigned || !row.state.rows?.length)
        return false;
    const plan = row.state;
    if (mode === 'plan') {
        if ((row.policy_revision ?? 0) !== plan.rule || route.revision !== plan.revision ||
            (!route.can_compress && plan.rows.some((r) => r.level)))
            return false;
    }
    if (reuse)
        return !!await validateSet(c, library, reuse.inputs.map(m => reuse.originals.get(m.event)), reuse);
    const ids = plan.rows.map((r) => r.record);
    if (!await historyIntact(c, library, ids))
        return false;
    const originals = new Map((await c.query("SELECT r,v,s,origin,digest,encode(sha256(convert_to(body,'UTF8')),'hex') AS verified_hash FROM original WHERE l=$1 AND r=ANY($2::text[])", [library, ids])).rows.map(r => [r.r, r]));
    return plan.rows.every((ref) => {
        const o = originals.get(ref.record);
        return o && o.v === ref.version && o.s === ref.source && o.origin === 'pcre-archive/' + ref.role + '/' + key &&
            o.digest === ref.digest && o.verified_hash === ref.digest;
    });
}
