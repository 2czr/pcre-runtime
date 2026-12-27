import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { vocabulary } from './dialogue.js';
import { scope } from './identities.js';
import { digest } from './retrieval.js';
import { tokens } from './workspace.js';
// This is a service-side allowlist per authenticated binding. Data writers cannot
// promote an arbitrary new record (or a successor) into a system instruction.
const pin = z.strictObject({
    record: z.string().regex(/^record_[a-f\d-]{36}$/),
    digest: z.string().regex(/^[a-f\d]{64}$/),
});
const projectPolicy = z.strictObject({
    project: scope,
    aliases: vocabulary.optional(),
    knowledgeLibraries: z.array(scope).max(64).default([]),
    requireRules: z.boolean().default(false),
    rules: z.array(pin).max(32).default([]),
    tools: z
        .array(pin.extend({ name: scope }))
        .max(64)
        .default([]),
});
export const prefixPolicies = z
    .array(projectPolicy)
    .max(128)
    .refine((rows) => new Set(rows.map((r) => r.project)).size === rows.length &&
    rows.every((r) => new Set([...r.rules, ...r.tools].map((x) => x.record)).size ===
        r.rules.length + r.tools.length));
const schema = z.strictObject({
    name: scope,
    description: z.string().max(8192),
    parameters: z.record(z.string(), z.unknown()),
});
export const deliverySchema = z.strictObject({
    order: z.enum(['stable', 'control']).default('stable'),
    history: z.enum(['none', 'search']).default('search'),
    tools: z
        .array(schema)
        .max(32)
        .default([])
        .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length),
});
// Only the same session_user's eligible routes are described. No raw ACL,
// settings, documents or other principals are exposed by this function.
export const prefixSQL = `
CREATE FUNCTION delivery_scope(ids text[]) RETURNS TABLE(lib text,origin_kind text,active_kind text,revision int,cap int,rights text[],role_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT s.lib,o.name,d.name,s.revision,s.cap,s.rights,a.role
 FROM scoped_permissions() s JOIN library b ON b.l=s.lib
 JOIN partition o ON o.p=b.p AND o.h=b.h
 JOIN partition d ON d.p=s.assigned AND d.h=b.h
 JOIN access_rule a ON a.login=session_user AND a.l=b.l
 WHERE b.l=ANY(ids) AND b.state='ready' AND s.rights @> ARRAY['read','retrieve','inject']::text[]
 ORDER BY s.lib
$$;
REVOKE ALL ON FUNCTION delivery_scope(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION delivery_scope(text[]) TO pcre_app;
`;
export async function preparePrefix(c, x, policy, verify, lockedRoutes) {
    // routed() takes shared transaction locks and rereads grants after any wait.
    const routes = lockedRoutes ?? (await c.query('SELECT * FROM routed($1,$2,true)', [x.project, x.topic])).rows;
    const pins = [...(policy?.rules ?? []), ...(policy?.tools ?? [])];
    const ids = routes.map((b) => b.l);
    // Never reuse grants across requests. Read the pins and delivery rights in
    // the same post-lock snapshot and keep the ordered scope identity unchanged.
    const result = pins.length
        ? await c.query(`
      SELECT session_user AS actor,d.*,
        CASE WHEN d.origin_kind=d.active_kind AND d.active_kind IN ('rules','tools')
        THEN (SELECT json_agg(json_build_object(
          'r',o.r,'l',o.l,'v',o.v,'digest',o.digest,'body',o.body))
          FROM original o WHERE o.l=d.lib AND o.r=ANY($2::text[])
          AND o.l IN(SELECT accessible('inject')) AND o.l IN(SELECT accessible('retrieve'))
          AND o.valid_from<=statement_timestamp() AND (o.valid_until IS NULL OR o.valid_until>statement_timestamp())
          AND current_history_record(o.r))
        END AS approved_pins
      FROM delivery_scope($1::text[]) d ORDER BY d.lib`, [ids, pins.map((p) => p.record)])
        : await c.query('SELECT session_user AS actor,* FROM delivery_scope($1::text[])', [ids]);
    const scopes = result.rows.map(({ approved_pins, ...scope }) => scope);
    const records = result.rows.flatMap(s => s.approved_pins ?? []);
    const eligible = (name) => scopes
        .filter((row) => row.origin_kind === name && row.active_kind === name)
        .map((row) => row.lib);
    // Index records enter evidence only through an operator-selected library.
    // Both its original and current partition must still be index.
    const knowledge = eligible('index').filter(l => x.namedEvidence && policy?.knowledgeLibraries.includes(l));
    const history = [...eligible('history'), ...knowledge];
    const rules = eligible('rules'), tools = eligible('tools');
    const selected = new Map(records.map((r) => [r.r, verify(r)]));
    const identity = [];
    const charged = {};
    const debit = (row, n) => {
        const group = routes.find((b) => b.l === row.l);
        const total = (charged[group.assigned] ?? 0) + n;
        if (total > group.cap)
            return false;
        charged[group.assigned] = total;
        identity.push([row.r, row.v, row.digest]);
        return true;
    };
    const instructions = [];
    for (const p of policy?.rules ?? []) {
        const row = selected.get(p.record);
        if (!row || row.digest !== p.digest || !rules.includes(row.l))
            continue;
        if (!debit(row, tokens((instructions.length ? '\n\n' : '') + row.body)))
            return null;
        instructions.push(row.body);
    }
    if (policy?.requireRules && (!instructions.length || instructions.length !== policy.rules.length))
        return null;
    const approved = [];
    // Select, charge and fingerprint in the same order as the transmitted
    // definitions. Never change a Harness-owned array in place.
    for (const offered of [...x.delivery.tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        for (const p of policy?.tools ?? []) {
            if (p.name !== offered.name)
                continue;
            const row = selected.get(p.record);
            if (!row || row.digest !== p.digest || !tools.includes(row.l))
                continue;
            let parsed;
            try {
                parsed = schema.safeParse(JSON.parse(row.body));
            }
            catch {
                continue;
            }
            if (!parsed.success || !isDeepStrictEqual(parsed.data, offered))
                continue;
            const cost = tokens(JSON.stringify({ type: 'function', function: parsed.data }));
            if (debit(row, cost))
                approved.push(parsed.data);
            break;
        }
    }
    // Keep the same selected contracts in the control arm. The official DSH
    // serializer places its tools array after messages in both arms.
    const system = instructions.join('\n\n');
    const stable = { system, tools: approved };
    const active = !!(system || approved.length);
    // Namespace is diagnostic only. Never look up a previous prefix by its hash.
    const key = active
        ? digest(JSON.stringify([x.project, x.topic, x.task, x.delivery.order, scopes, identity, stable]))
        : null;
    const cost = active
        ? tokens(JSON.stringify({
            ...(system ? { system } : {}),
            ...(approved.length
                ? { tools: approved.map((t) => ({ type: 'function', function: t })) }
                : {}),
        }))
        : 0;
    return { history, charged, stable, key, active, cost, order: x.delivery.order };
}
