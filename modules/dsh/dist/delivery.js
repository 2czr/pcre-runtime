import { channel } from 'node:diagnostics_channel';
import { taskId, recoveryRequest, recover, writeToolResults, priorTools, envelopeCost } from './continuity.js';
export { taskId } from './continuity.js';
export const route = 'pcre-deepseek';
const upstream = 'deepseek-official';
const plainUser = (m) => m.role === 'user' && ['user', 'user-rpc'].includes(m.source?.kind) &&
    m.content?.length === 1 && m.content[0].type === 'text' && typeof m.content[0].text === 'string';
// A byte can leave the fixed budget only if this exact message can enter
// the Core history plan. Oversized text and tool-bearing turns stay pinned.
export function historyBody(m) {
    const plain = plainUser(m) || (m.role === 'assistant' && m.content?.length === 1 && m.content[0].type === 'text' && !m.toolCalls?.length);
    const text = plain ? m.content[0].text : undefined;
    return typeof text === 'string' && text.length <= 32768 && text.trim() ? text : undefined;
}
// Consider the entire current tool exchange or none of it. Truncation can
// hide a conflicting value. The host still receives every original block.
export function toolEvidence(outputs) {
    const supplied = [];
    let size = 0;
    for (const output of outputs) {
        if (typeof output !== 'string' || output.includes('\0') || Buffer.from(output).toString() !== output)
            return;
        if (!output.trim())
            continue;
        size += output.length;
        if (size > 32768 || supplied.length >= 8)
            return;
        supplied.push(output);
    }
    return supplied;
}
const views = new WeakMap();
function dropView(client) {
    clearTimeout(views.get(client)?.timer);
    views.delete(client);
}
// A trusted Harness ends the task explicitly. Do not infer completion
// from a model finish event (one task may span many model turns).
export async function endProjectedTask(client, project, library, task) {
    const view = views.get(client);
    if (!view || view.scope !== JSON.stringify([project, task, library]))
        throw Error('PCRE unknown active task');
    const result = await client.call({ op: 'endTask', project, library, task, generation: view.generation });
    if (!result?.ended || !result.originalsRetained)
        throw Error('PCRE task end unconfirmed');
    if (views.get(client) === view)
        dropView(client);
    return result;
}
function projectedRow(row) {
    const { record, version, source, digest, role, derived, level, reason, text, encoding } = row;
    return { record, version, source, digest, role, derived, level, reason, text, encoding: encoding ? { ...encoding } : undefined };
}
// Only plain earlier turns are replaceable. Never mutate the session, tool pairs or current turn.
export async function projectHistory(messages, index, client, library, project, task, current, cost, available, supplied, delivery) {
    const positions = [], pinned = [];
    const priorParents = new Map();
    const items = [];
    for (let i = 0; i < index; i++) {
        const m = messages[i];
        const dependsOn = m.parentId ? priorParents.get(m.parentId) ?? [] : undefined;
        if (m.id && m.content?.length === 1 && m.content[0].type === 'text') {
            // Keep every earlier match in order, including pinned text parents.
            priorParents.set(m.id, [...(priorParents.get(m.id) ?? []), taskId(JSON.stringify([m.id, m.content[0].text]))]);
        }
        const body = historyBody(m);
        if (body === undefined) {
            pinned.push(m);
            continue;
        }
        positions.push(i);
        items.push({ role: m.role, body, event: taskId(JSON.stringify([m.id ?? i, body])),
            ...(dependsOn ? { dependsOn } : {}) });
    }
    if (!items.length)
        return { messages, generation: undefined };
    if (items.length > 512)
        throw Error('PCRE history batch exceeds the supported record count');
    const pinnedTokens = pinned.length ? cost(pinned) : 0;
    const scope = JSON.stringify([project, task, library]);
    const keys = items.map(m => taskId(JSON.stringify([m.event, m.role, m.dependsOn])));
    const prior = delivery ? views.get(client) : undefined;
    const reusable = prior?.scope === scope && prior.keys.every((key, i) => keys[i] === key) ? prior : undefined;
    if (prior && !reusable)
        dropView(client);
    const request = { op: 'historyPlan', project, library, task, query: current.slice(0, 256), current, pinnedTokens,
        supplied, ...(delivery ? { delivery, incremental: true } : {}), available: Math.max(0, available + pinnedTokens) };
    async function fetchPlan(view) {
        const base = view ? { token: view.token, count: view.rows.length, generation: view.generation } : undefined;
        let result;
        try {
            result = await client.call({ ...request, ...(base ? { base } : {}), items: items.slice(base?.count ?? 0) });
        }
        catch (error) {
            dropView(client);
            // Only a named cache miss can trigger a complete revalidation. No
            // retry on stale generation, grant error, corrupt data or I/O failure.
            if (!base || error.status !== 409 || error.message !== 'FRAME_EXPIRED')
                throw error;
            result = await client.call({ ...request, items, expectedGeneration: base.generation });
            view = undefined;
        }
        if (result.transfer) {
            const { keep, total, changed, checked } = result.transfer;
            const count = view?.rows.length ?? 0;
            if (!Array.isArray(changed) || changed.some((pos, i) => !Number.isSafeInteger(pos) ||
                pos < 0 || pos >= count || i > 0 && pos <= changed[i - 1]) || keep !== (changed[0] ?? count) ||
                total !== items.length || checked !== total - count || result.rows?.length !== checked + changed.length)
                throw Error('PCRE invalid history boundary');
            const rows = view?.rows.slice() ?? [];
            for (let j = 0; j < changed.length; j++)
                rows[changed[j]] = result.rows[j];
            rows.push(...result.rows.slice(changed.length));
            return { ...result, rows };
        }
        return result;
    }
    let plan = await fetchPlan(reusable);
    // Continue a bounded batch only while the actual window is under pressure.
    // The service rechecks all records and grants in every transaction.
    for (let i = 1; i < items.length && plan.pending && plan.changed > 0 && plan.windowPressure; i++) {
        const next = await fetchPlan();
        if (next.rule !== plan.rule || next.revision !== plan.revision || next.active >= plan.active)
            throw Error('PCRE history plan changed during dispatch');
        plan = next;
    }
    if (plan.rows?.length !== items.length)
        throw Error('Invalid history plan');
    const output = messages.slice();
    for (const [i, row] of plan.rows.entries()) {
        if (i < (plan.transfer?.keep ?? 0)) {
            // This range was already verified and the host content keys matched.
            // Use the current envelope so host-owned IDs and metadata never regress.
            if (row.level) {
                const pos = positions[i], m = messages[pos];
                output[pos] = { ...m, content: [{ ...m.content[0], text: row.text }] };
            }
            continue;
        }
        if (!row.record || !row.version || !row.source || row.digest !== taskId(items[i].body) || row.role !== items[i].role)
            throw Error('History mapping mismatch');
        if (!row.level)
            continue;
        if (!row.text || row.derived !== taskId(row.text) || !['social', 'repeat', 'paragraphs'].includes(row.reason))
            throw Error('History derivation mismatch');
        if (row.reason === 'social') {
            const expected = row.level === 1 ? '[重复问候 #' + (items.slice(0, i).findLastIndex(m => m.body === items[i].body && m.role === items[i].role) + 1) + ']' : '[寒暄 #' + (i + 1) + ']';
            if (row.text !== expected || !/^(?:(?:早上好|下午好|晚上好|大家好|您好|你好|辛苦了|谢谢(?:大家|你们|您|你)?|非常感谢|感谢大家|回头见|再见|祝大家工作顺利|祝大家周末愉快|祝您生活愉快|多谢|hello|thanks|good morning|thank you)[，。！？、!,. \n]*)+$/iu.test(items[i].body))
                throw Error('PCRE invalid greeting mapping');
        }
        if (row.reason === 'paragraphs') {
            const lines = items[i].body.split('\n'), short = row.text.split('\n');
            const safe = lines.length === short.length && !items[i].body.includes('[PCRE ↩') &&
                short.every((line, k) => {
                    if (line === lines[k])
                        return true;
                    const match = /^\[PCRE ↩([1-9]\d*)\]$/u.exec(line);
                    const ref = match ? Number(match[1]) - 1 : -1;
                    return ref >= 0 && ref < k && lines[k].length >= 32 && short[ref] === lines[k];
                });
            if (!safe) {
                row.level = 0;
                continue;
            } // Never cache invalid replacements.
        }
        if (row.reason === 'repeat') {
            const { count, offset, unitHash } = row.encoding;
            const marker = '[PCRE ×' + count + ' ' + row.record + '] ';
            const unit = row.text.slice(offset + marker.length);
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) || count < 3 ||
                !row.text.startsWith(marker, offset) || !unit || taskId(unit) !== unitHash || offset + count * unit.length !== items[i].body.length ||
                row.text.slice(0, offset) + unit.repeat(count) !== items[i].body)
                throw Error('PCRE invalid repeat mapping');
        }
        const pos = positions[i], m = messages[pos];
        output[pos] = { ...m, content: [{ ...m.content[0], text: row.text }] };
    }
    if (!Number.isSafeInteger(plan.generation) || plan.generation < 1)
        throw Error('PCRE missing history generation');
    if (plan.transfer) {
        const frozen = taskId(JSON.stringify(plan.rows.map((r) => [r.record, r.version, r.source, r.role, r.derived])));
        if (plan.frozen !== frozen)
            throw Error('PCRE invalid history manifest');
        dropView(client);
        if (plan.transfer.token) {
            const view = { scope, token: plan.transfer.token, generation: plan.generation, keys,
                rows: plan.rows.map((r, i) => i < plan.transfer.keep ? r : projectedRow(r)) };
            view.timer = setTimeout(() => { if (views.get(client) === view)
                views.delete(client); }, 60000).unref();
            views.set(client, view);
        }
    }
    return { messages: output, generation: plan.generation };
}
const join = (a, b) => [a, b].filter(Boolean).join('\n\n');
const legacy = (m) => m.source?.kind === 'plugin' && m.source.plugin === 'pcre-v2' && m.source.form === 'recall';
// The agent-loop request and message log are immutable. A registered adapter
// receives them after pre-step and prepares a detached view for one dispatch.
// Never append recovered evidence to session history or turn it into instructions.
export async function projectRequest(options, client, config, project, lookup) {
    const reserve = Math.min(config.reserve ?? 1024, options.maxTokens ?? Infinity);
    if (!Number.isSafeInteger(reserve) || reserve < 1)
        throw Error('Invalid PCRE response reserve');
    const base = {
        ...options,
        provider: upstream,
        maxTokens: Math.min(options.maxTokens ?? reserve, reserve),
    };
    let messages = base.messages.filter((m) => !legacy(m));
    if (!options.sessionId || options.purpose)
        return { ...base, messages };
    const task = taskId(options.sessionId);
    const index = messages.findLastIndex((m) => m.role === 'user' && ['user', 'user-rpc'].includes(m.source?.kind));
    if (index < 0)
        return { ...base, messages };
    const user = messages[index];
    const current = user.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
    if (!current.trim())
        return { ...base, messages };
    const names = new Set(config.tools ?? []);
    const tools = (options.tools ?? [])
        .filter((t) => names.has(t.name))
        .map(({ name, description, parameters }) => ({ name, description, parameters }));
    // Bound host overhead locally without passing the rest of the session to PCRE.
    // Use the same local encoding as Core. Raw UTF-8 length counts bytes,
    // which can exhaust the window on retained multilingual turns.
    const cost = await envelopeCost(client);
    const window = config.window ?? 8192;
    const protocolReserve = 96;
    const past = config.archiveLibrary ? await priorTools(client, { project, library: config.archiveLibrary, task }, config.transientTools?.filter(n => config.archiveTools?.includes(n)), messages, index, current, false, config.settledTools) : undefined;
    if (past)
        messages = past.input;
    const priorTurns = [];
    for (const m of messages.slice(0, index)) {
        if (m.role !== 'user' || !['user', 'user-rpc'].includes(m.source?.kind))
            continue;
        if (!plainUser(m) || !m.content[0].text.trim() || m.content[0].text.length > 256)
            priorTurns.length = 0;
        else
            priorTurns.push(m.content[0].text);
    }
    const exchange = toolEvidence(messages.slice(index + 1)
        .filter(m => m.role === 'toolResult' && !m.isError)
        .map(m => m.content?.length && m.content.every((b) => b.type === 'text' && typeof b.text === 'string')
        ? m.content.map((b) => b.text).join('\n') : undefined));
    const supplied = exchange ?? [];
    let historyReceipt;
    if (config.archiveLibrary && config.history !== 'none' && recoveryRequest(current)) {
        const restored = await recover(client, project, config.archiveLibrary, task, window - reserve - protocolReserve, messages.slice(0, index));
        historyReceipt = restored.receipt;
        if (restored.text)
            messages[index] = { ...user, content: [...user.content, { type: 'text', text: restored.text }] };
    }
    else if (index > 0 && config.archiveLibrary && config.history !== 'none') {
        // Charge selected tool definitions in Core alongside rules, once.
        const fixed = cost({ ...base, signal: undefined, tools: undefined, messages: messages.map((m, i) => i < index && historyBody(m) !== undefined
                ? { ...m, content: [{ ...m.content[0], text: '' }] } : m) });
        const plan = await projectHistory(messages, index, client, config.archiveLibrary, project, task, current, cost, window - reserve - protocolReserve - fixed, supplied, { history: config.history, order: config.order, tools });
        messages = plan.messages;
        if (plan.generation)
            historyReceipt = { library: config.archiveLibrary, generation: plan.generation, mode: 'plan' };
    }
    const hostEnvelope = {
        ...base,
        tools: undefined,
        signal: undefined,
        messages: messages.map((m, i) => i !== index ? m : { ...m, content: m.content.filter((b) => b.type !== 'text' || !user.content.includes(b)) }),
    };
    const result = await client.call({
        op: 'context',
        historyReceipt,
        toolReceipt: past?.receipt,
        project,
        query: current.slice(0, 256),
        current,
        window,
        evidenceBudget: config.evidenceBudget,
        reserve,
        overhead: cost(hostEnvelope) + protocolReserve,
        task,
        priorTurns: priorTurns.slice(-8),
        supplied: supplied.length ? supplied : undefined,
        opaqueExchange: exchange ? undefined : true,
        delivery: { history: config.history, order: config.order, tools },
        lookup: !exchange || config.history === 'none' ? undefined : lookup,
    });
    options.signal?.throwIfAborted();
    const { stable, dynamic, order } = result.delivery;
    const system = order === 'stable' ? join(stable.system, base.system) : join(base.system, stable.system);
    const refs = dynamic.references;
    if (result.historyDecision?.clarification) {
        messages[index] = { ...user, content: [...messages[index].content,
                { type: 'text', text: '\n\nPCRE 存在歧义。' + result.historyDecision.clarification }] };
    }
    else if (refs.length && (!lookup || result.evidence?.state === 'ready')) {
        const payload = lookup ? result.evidence.text : JSON.stringify(refs);
        messages[index] = {
            ...user,
            content: [...messages[index].content, { type: 'text', text: '\n\nPCRE evidence only. ' + payload }],
        };
    }
    const projected = {
        ...base,
        messages,
        system: system || undefined,
        tools: stable.tools.length ? stable.tools : undefined,
    };
    // Recheck with the final escaped evidence and selected tool definitions.
    // Never drop a mandatory rule, truncate a reference or consume output reserve.
    if (cost({ ...projected, signal: undefined }) + protocolReserve + reserve > window)
        throw Error('PCRE dispatch exceeds local context budget');
    if (config.archiveLibrary && config.archiveTools?.length) {
        const tail = messages.slice(index + 1);
        const approved = stable.tools.map((t) => t.name).filter((n) => config.archiveTools.includes(n));
        await writeToolResults(client, { project, task, library: config.archiveLibrary }, approved, tail.filter(m => m.role === 'assistant').flatMap(m => (m.toolCalls ?? []).map((c) => ({ id: c.id, name: c.name, args: c.arguments }))), tail.filter(m => m.role === 'toolResult' && !m.isError).map(m => ({ id: m.toolCallId ?? m.callId, output: m.content })), config.onToolReceipt);
    }
    return projected;
}
export function installDelivery(ctx, client, project, lookup) {
    const llm = ctx.get('llm');
    if (!llm?.registerAdapter)
        return false;
    const config = JSON.parse(process.env.PCRE_SEVEN_JSON);
    const describe = (m) => ({ ...m, provider: route });
    llm.registerAdapter([route], {
        providerInfo: () => ({ id: route, name: 'PCRE · DeepSeek' }),
        providerRetryPolicy: () => llm.listProviders().some((p) => p.id === upstream)
            ? llm.providerRetryPolicy(upstream)
            : undefined,
        listModels: async () => (await llm.listModels(upstream)).map(describe),
        resolveModel: async (_, model, signal) => describe(await llm.resolveModelInfo(upstream, model, signal)),
        async *stream(options) {
            // Resolve the capacity from the same upstream route that receives the
            // final request. An explicit operator limit can only reduce that window.
            const info = await llm.resolveModelInfo(upstream, options.model, options.signal);
            const capacity = info?.context?.contextWindow;
            const window = Number.isSafeInteger(capacity) && capacity > 0
                ? Math.min(capacity, config.window ?? Infinity, 1000000)
                : config.window;
            const audit = channel('pcre.dsh.local-projection');
            const auditing = config.localAudit === true && audit.hasSubscribers && !options.purpose;
            const receipts = channel('pcre.dsh.tool-receipt');
            const onToolReceipt = receipts.hasSubscribers ? (proof) => receipts.publish(proof) : undefined;
            const outgoing = await projectRequest(options, client, { ...config, window, onToolReceipt }, project, lookup)
                .catch(error => {
                if (auditing)
                    audit.publish({ rejected: error.status });
                throw error;
            });
            if (auditing)
                audit.publish(structuredClone({ before: options.messages, after: outgoing.messages, tools: outgoing.tools }));
            let status = 'cancelled';
            try {
                for await (const part of llm.stream(outgoing)) {
                    if (part.type === 'finish')
                        status = part.reason?.kind === 'error' ? 'failed' : 'completed';
                    yield part;
                }
            }
            catch (error) {
                status = options.signal?.aborted ? 'cancelled' : 'failed';
                throw error;
            }
            finally {
                if (options.sessionId && !options.purpose)
                    await client.call({ op: 'outcome', task: taskId(options.sessionId), project, stage: 'model', status })
                        .catch(() => console.warn('PCRE outcome audit unavailable'));
            }
        },
    });
    return true;
}
