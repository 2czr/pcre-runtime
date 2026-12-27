import { z } from 'zod';
import { scope } from './identities.js';
import { digest } from './retrieval.js';
import { historyIntact, repeatSuffix } from './history-integrity.js';
import { planHistory } from './history.js';
import { tokens } from './workspace.js';
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.strictObject({ event: sha, digest: sha, name: scope });
const requested = identity.extend({ settled: z.strictObject({ record: scope, version: scope, source: scope }).optional() });
const proof = identity.extend({ record: scope, version: scope, source: scope, folded: z.boolean().optional() });
export const toolReceipt = z.strictObject({ library: scope, rows: z.array(proof).min(1).max(64) });
export const toolWindow = z.strictObject({ op: z.literal('toolWindow'), project: scope, task: scope, library: scope,
    current: z.string().min(1).max(32768), rows: z.array(requested).min(1).max(64) });
// Both projection and dispatch perform a fresh routed read. A host reference
// is never authority to replay an unavailable, superseded or foreign tool.
async function verified(c, x, confirm = false) {
    const l = x.library;
    const route = (await c.query("SELECT *,session_user AS actor FROM routed($1,NULL,true,true) WHERE l=$2 AND allowed(l,'write')", [x.project, l])).rows[0];
    if (!route)
        return;
    const origin = 'pcre-archive/tool/' + digest(JSON.stringify([route.actor, x.project, x.task]));
    const events = x.rows.map(r => digest(origin + '/' + r.event));
    if (new Set(events).size !== events.length)
        return;
    const data = (await c.query(confirm
        ? "SELECT r,v,s,digest,event,encode(sha256(convert_to(body,'UTF8')),'hex') AS verified_hash FROM original WHERE l=$1 AND origin=$2 AND event=ANY($3::text[])"
        : 'SELECT r,v,s,body,digest,event FROM original WHERE l=$1 AND origin=$2 AND event=ANY($3::text[])', [l, origin, events])).rows;
    if (data.length !== events.length || !await historyIntact(c, l, data.map(d => d.r)))
        return;
    const index = new Map(data.map(d => [d.event, d]));
    const ordered = events.map(e => index.get(e));
    if (ordered.some((d, i) => !d || d.digest !== x.rows[i].digest || (confirm ? d.verified_hash : digest(d.body)) !== d.digest))
        return;
    return { ordered, canCompress: route.can_compress };
}
export async function projectTools(c, x) {
    const data = await verified(c, x);
    if (!data)
        return;
    const independent = !/^\s*\d\s*$/u.test(x.current) && planHistory({ current: x.current, query: x.current.slice(0, 256) }).reason === 'standalone';
    const rows = [];
    for (const [i, d] of data.ordered.entries()) {
        const entry = JSON.parse(d.body);
        const a = x.rows[i];
        if (entry.name !== a.name || digest(JSON.stringify(['tool', entry.id])) !== a.event)
            return;
        if (a.settled && (a.settled.record !== d.r || a.settled.version !== d.v || a.settled.source !== d.s))
            return;
        const proof = { name: a.name, event: a.event, digest: a.digest, record: d.r, version: d.v, source: d.s };
        const out = entry.output;
        const text = typeof out === 'string' ? out : Array.isArray(out) && out.length === 1 && out[0]?.type === 'text' ? out[0].text : undefined;
        // Only the trusted host can mark an exact completed invocation as
        // having no outstanding dependencies. A follow-up always needs the
        // original. Never use the marker to substitute an error or a tool call.
        if (a.settled && independent && data.canCompress && typeof text === 'string' && text.length >= 4096) {
            rows.push({ proof, offload: true });
            continue;
        }
        // Only fold a provably identical suffix of a completed text result.
        // Keep the literal and multiplicity. Dependencies and all open requests
        // use the original. Never promote result content into instructions.
        const fold = independent && data.canCompress && typeof text === 'string' && text.length >= 4096
            ? repeatSuffix(text, d.r) : undefined;
        rows.push({ proof, fold: fold && tokens(fold.text) < tokens(text) ? fold : undefined });
    }
    return { rows };
}
export async function confirmTools(c, project, task, receipt) {
    const data = await verified(c, { project, task, ...receipt }, true);
    return !!data && data.ordered.every((d, i) => {
        const ref = receipt.rows[i];
        return d.r === ref.record && d.v === ref.version && d.s === ref.source &&
            (!ref.folded || data.canCompress);
    });
}
