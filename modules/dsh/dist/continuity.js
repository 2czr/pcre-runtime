import { createHash } from 'node:crypto';
export const taskId = (id) => createHash('sha256').update(id).digest('hex');
export const recoveryRequest = (text) => /^(?:请)?(?:恢复|回读)(?:已裁剪的|上一段)(?:历史|对话)(?:原文)?[。！!]?$/.test(text.trim());
// Do not replace the last complete mapping with the surviving suffix before
// reading it. Only subtract a proven overlap. Never replay tools or roles.
export async function recover(client, project, library, task, budget, prior) {
    const snapshot = await client.call({ op: 'restoreWindow', project, task, library, budget: Math.max(1, budget) });
    const rows = snapshot.rows;
    if (!Number.isSafeInteger(snapshot.generation) || snapshot.generation < 1 ||
        !Array.isArray(rows) || !rows.length || rows.length > 512 ||
        rows.some(r => !r.record || !r.version || !r.source || typeof r.body !== 'string' ||
            !['user', 'assistant', 'tool', 'checkpoint'].includes(r.role) || taskId(r.body) !== r.digest) ||
        new Set(rows.map(r => r.record)).size !== rows.length)
        throw Error('PCRE invalid recovery');
    const retained = prior.filter(m => (m.role === 'assistant' && !m.toolCalls?.length || m.role === 'user' && ['user', 'user-rpc'].includes(m.source?.kind)) &&
        m.content?.length === 1 && m.content[0].type === 'text' && typeof m.content[0].text === 'string' &&
        m.content[0].text.trim() && m.content[0].text.length <= 32768);
    const offset = rows.length - retained.length;
    if (offset < 0 || retained.some((m, i) => rows[offset + i].role !== m.role || rows[offset + i].body !== m.content[0].text))
        throw Error('PCRE recovery suffix mismatch');
    return { receipt: { library, generation: snapshot.generation, mode: 'restore' },
        text: offset ? '\n\nPCRE historical data only. ' + JSON.stringify(rows.slice(0, offset)) : '' };
}
// Explicit operator opt-in. The Harness owns execution. Persist only the
// complete result of a unique, approved, already completed tool invocation.
export async function writeToolResults(client, binding, approved, calls, results, onReceipt) {
    const pending = results.map(({ id, output }) => {
        const matched = calls.filter(c => c.id === id);
        if (!matched.some(c => approved.includes(c.name)))
            return;
        if (typeof id !== 'string' || !id || matched.length !== 1 || results.filter(r => r.id === id).length !== 1)
            throw Error('PCRE ambiguous tool result');
        const { name, args } = matched[0];
        const body = JSON.stringify({ id, name, argumentsDigest: taskId(JSON.stringify(args ?? null)), output });
        if (output === undefined || body.length > 196608)
            throw Error('PCRE invalid tool result');
        return { body, event: taskId(JSON.stringify(['tool', id])) };
    });
    for (const item of pending) {
        if (!item)
            continue;
        const receipt = await client.call({ op: 'archive', ...binding, role: 'tool', ...item });
        if (!receipt.verified || !receipt.record || !receipt.version || receipt.digest !== taskId(item.body))
            throw Error('PCRE tool archive mismatch');
        if (onReceipt) {
            if (!receipt.source)
                throw Error('PCRE missing tool source');
            const { id, name, argumentsDigest } = JSON.parse(item.body);
            const { record, version, source, digest } = receipt;
            onReceipt({ ...binding, id, name, argumentsDigest, record, version, source, digest });
        }
    }
}
// Only explicitly enabled, completed, earlier exchanges participate. The
// caller's messages remain the durable host view even after a failed call.
export async function priorTools(client, binding, allowed, input, index, current, responses, settled = []) {
    if (!allowed?.length || !index)
        return { input };
    const calls = new Map();
    const duplicates = new Set();
    const pending = [];
    const results = new Set();
    for (let pos = 0; pos < index; pos++) {
        const m = input[pos];
        const actions = responses ? (m.type === 'function_call' ? [{ id: m.call_id, name: m.namespace ? m.namespace + '.' + m.name : m.name, arguments: m.arguments }] : [])
            : m.role === 'assistant' ? m.toolCalls ?? [] : [];
        for (const a of actions) {
            if (calls.has(a.id))
                duplicates.add(a.id);
            calls.set(a.id, { id: a.id, name: a.name, args: a.arguments });
        }
        if (responses ? m.type !== 'function_call_output' || m.status && m.status !== 'completed' : m.role !== 'toolResult' || m.isError)
            continue;
        const id = responses ? m.call_id : m.toolCallId ?? m.callId;
        const call = calls.get(id);
        if (!call || !allowed.includes(call.name)) {
            const t = responses ? m.output : m.content?.[0]?.text;
            if (typeof t === 'string' && t.startsWith('[PCRE archived tool '))
                throw Error('PCRE unpaired tool reference');
            continue;
        }
        if (results.has(id))
            duplicates.add(id);
        results.add(id);
        const output = responses ? m.output : m.content;
        const argumentsDigest = taskId(JSON.stringify(call.args ?? null));
        const body = JSON.stringify({ id, name: call.name, argumentsDigest, output });
        const found = settled.filter(h => h.id === id && h.task === binding.task && h.library === binding.library && h.project === binding.project);
        const handle = found[0];
        if (found.length > 1 || handle && (handle.name !== call.name || handle.argumentsDigest !== argumentsDigest))
            throw Error('PCRE tool binding mismatch');
        const text = responses ? output : output?.length === 1 && output[0].type === 'text' ? output[0].text : undefined;
        const stub = !!handle && text === toolMarker(handle);
        if (!stub && typeof text === 'string' && text.startsWith('[PCRE archived tool '))
            throw Error('PCRE unbound tool reference');
        if (!stub && body.length < 4096 && !handle)
            continue;
        const digest = stub ? handle.digest : taskId(body);
        if (handle && handle.digest !== digest)
            throw Error('PCRE stale settled result');
        pending.push({ pos, name: call.name, event: taskId(JSON.stringify(['tool', id])), digest, handle, stub });
    }
    if (!pending.length)
        return { input };
    if (duplicates.size)
        throw Error('PCRE ambiguous tool history');
    const rows = pending.map(({ pos, handle, stub, ...r }) => handle && index === input.length - 1 ? { ...r, settled: {
            record: handle.record, version: handle.version, source: handle.source
        } } : r);
    const view = await client.call({ op: 'toolWindow', ...binding, current, rows });
    if (view.rows?.length !== rows.length)
        throw Error('PCRE missing tool mapping');
    const projected = input.slice();
    const proofs = [];
    for (const [i, { proof, fold, offload }] of view.rows.entries()) {
        const { pos, name, event, digest } = pending[i];
        if (!proof?.record || !proof.version || !proof.source || proof.event !== event || proof.digest !== digest || proof.name !== name)
            throw Error('PCRE tool mapping mismatch');
        const { handle, stub } = pending[i];
        if (handle && (handle.record !== proof.record || handle.version !== proof.version || handle.source !== proof.source))
            throw Error('PCRE stale tool reference');
        if (offload) {
            if (!handle || fold)
                throw Error('PCRE unapproved tool eviction');
            const m = input[pos], text = toolMarker(handle);
            projected[pos] = responses ? { ...m, output: text } : { ...m, content: [{ ...m.content[0], text }] };
        }
        else if (stub) {
            const output = await readToolResult(client, handle);
            projected[pos] = responses ? { ...input[pos], output } : { ...input[pos], content: output };
        }
        else if (fold) {
            const m = input[pos], text = responses ? m.output : m.content?.[0]?.text;
            const { offset, count, unitHash } = fold;
            const marker = '[PCRE ×' + count + ' ' + proof.record + '] ';
            const unit = fold.text.slice(offset + marker.length);
            if (typeof text !== 'string' || (!responses && (m.content.length !== 1 || m.content[0].type !== 'text')) ||
                !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) || count < 3 ||
                !fold.text.startsWith(marker, offset) || !unit || taskId(unit) !== unitHash ||
                offset + count * unit.length !== text.length || fold.text.slice(0, offset) + unit.repeat(count) !== text)
                throw Error('PCRE tool derivation mismatch');
            projected[pos] = responses ? { ...m, output: fold.text } : { ...m, content: [{ ...m.content[0], text: fold.text }] };
        }
        proofs.push({ ...proof, folded: !!fold || !!offload });
    }
    return { input: projected, receipt: { library: binding.library, rows: proofs } };
}
// Token counts depend on the exact serialized envelope, never on a previous
// authorization. Retain only a bounded set of digests and integer counts.
const envelopeSizes = new WeakMap();
export async function envelopeCost(client) {
    const { encode } = await import('gpt-tokenizer/encoding/o200k_base');
    let sizes = envelopeSizes.get(client);
    if (!sizes)
        envelopeSizes.set(client, sizes = new Map());
    return (value) => {
        const text = JSON.stringify(value);
        const key = text.length >= 2048 ? taskId(text) : undefined;
        if (key) {
            const n = sizes.get(key);
            if (n !== undefined)
                return n;
        }
        const n = encode(text, { disallowedSpecial: new Set() }).length;
        if (key) {
            if (sizes.size >= 24)
                sizes.delete(sizes.keys().next().value);
            sizes.set(key, n);
        }
        return n;
    };
}
// Explicit Harness read after eviction. The handle contains no tool output
// or arguments. Core revalidates session, task, current version and chunks.
export function toolMarker(h) {
    return '[PCRE archived tool ' + JSON.stringify([h.record, h.version, h.source, h.digest]) + ']';
}
export async function readToolResult(client, handle) {
    const row = await client.call({ op: 'read', task: handle.task, project: handle.project, record: handle.record });
    if (row.r !== handle.record || row.v !== handle.version || row.l !== handle.library ||
        !row.origin?.startsWith('pcre-archive/tool/') || row.s !== handle.source ||
        row.digest !== handle.digest || taskId(row.body) !== handle.digest)
        throw Error('PCRE stale tool handle');
    const value = JSON.parse(row.body);
    if (value.id !== handle.id || value.name !== handle.name || value.argumentsDigest !== handle.argumentsDigest ||
        value.output === undefined)
        throw Error('PCRE tool identity mismatch');
    return value.output;
}
