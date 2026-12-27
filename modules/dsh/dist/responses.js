import { isDeepStrictEqual } from 'node:util';
import { historyBody, projectHistory, taskId, toolEvidence } from './delivery.js';
import { recoveryRequest, recover, writeToolResults, priorTools, envelopeCost } from './continuity.js';
export async function projectResponses(body, client, binding) {
    const { project, library, window, turns } = binding;
    const reserve = Math.max(binding.reserve, body.max_output_tokens ?? 0);
    if (!Number.isSafeInteger(window) || !Number.isSafeInteger(reserve) || reserve < 1 || reserve >= window)
        throw Error('PCRE Responses window exceeded');
    if (!binding.thread ||
        body.previous_response_id ||
        body.conversation ||
        !Array.isArray(body.input))
        throw Error('PCRE requires a bound stateless Responses request');
    const task = taskId(binding.thread);
    const cost = await envelopeCost(client);
    const approvedTurns = new Set(turns);
    const messages = body.input.map((m) => {
        const blocks = Array.isArray(m?.content) ? m.content : [];
        const texts = blocks.filter((b) => b?.type === 'input_text');
        const block = texts[0];
        if (m?.role !== 'user' ||
            (m.type && m.type !== 'message') ||
            texts.length !== 1 ||
            blocks.some((b) => !['input_text', 'input_image', 'input_file'].includes(b?.type)) ||
            block?.type !== 'input_text' ||
            typeof block.text !== 'string' ||
            !approvedTurns.has(taskId(block.text)))
            return { role: 'pinned', original: m };
        if (blocks.length > 1)
            return { role: 'pinned', original: m, boundText: block.text };
        return { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: block.text }] };
    });
    const index = body.input.findLastIndex((m) => m?.role === 'user');
    const observed = messages.filter((m) => m.role === 'user' || m.boundText !== undefined);
    const turnText = (m) => m?.boundText ?? m?.content?.[0]?.text;
    if (observed.length !== turns.length ||
        observed.some((m, i) => taskId(turnText(m)) !== turns[i]))
        throw Error('PCRE incomplete or reordered turn history');
    const current = turnText(messages[index]);
    if (!current?.trim() || taskId(current) !== turns.at(-1))
        throw Error('PCRE unbound current turn');
    const tools = (binding.managedNamespaces ?? []).flatMap((ns) => {
        const matches = (body.tools ?? []).filter((t) => t.name === ns.name);
        if (matches.length !== 1 || !isDeepStrictEqual(matches[0], ns))
            throw Error('PCRE changed tool namespace');
        return ns.tools.map((t) => ({
            name: ns.name + '.' + t.name,
            description: t.description,
            parameters: t.parameters,
        }));
    });
    // Canonicalize only the authenticated namespace slots. Host-owned tools,
    // their positions and the original request remain untouched.
    if (binding.managedNamespaces?.length) {
        const byName = new Map(binding.managedNamespaces.map(ns => [ns.name, ns]));
        if (byName.size !== binding.managedNamespaces.length)
            throw Error('PCRE duplicate namespace');
        const ordered = [...byName.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        let n = 0;
        body = { ...body, tools: body.tools.map((t) => byName.has(t.name) ? ordered[n++] : t) };
    }
    const past = await priorTools(client, { project, library, task }, binding.transientTools?.filter(name => binding.archiveTools?.includes(name)), body.input, index, current, true, binding.settledTools);
    if (past.receipt) {
        body = { ...body, input: past.input };
        for (let i = 0; i < index; i++)
            if (messages[i].role === 'pinned')
                messages[i] = { ...messages[i], original: past.input[i] };
    }
    const exchange = toolEvidence(body.input.slice(index + 1)
        .filter((m) => m?.type === 'function_call_output')
        .map((m) => m.output));
    const supplied = exchange ?? [];
    const restored = recoveryRequest(current)
        ? await recover(client, project, library, task, window - reserve - 96, messages.slice(0, index)) : undefined;
    // Core bills the verified tool schemas along with pinned rules. Keep
    // namespace wrappers and host-only fields in the host budget. The final
    // bound below still encodes every byte of the real request.
    const managed = new Set(binding.managedNamespaces?.map(ns => ns.name));
    const budgetTools = managed.size ? body.tools.map((ns) => managed.has(ns.name)
        ? { ...ns, tools: ns.tools.map(({ name, description, parameters, ...rest }) => rest) } : ns) : body.tools;
    const fixed = restored || index === 0 ? 0 : cost({
        ...body, tools: budgetTools,
        input: body.input.map((m, i) => i < index && historyBody(messages[i]) !== undefined
            ? { ...m, content: [{ ...m.content[0], text: '' }] }
            : m),
    });
    const plan = restored ? { messages, generation: undefined } : await projectHistory(messages, index, client, library, project, task, current, cost, window - reserve - fixed - 96, supplied, { history: 'search', tools });
    const input = body.input.map((m, i) => plan.messages[i] === messages[i]
        ? m
        : { ...m, content: [{ ...m.content[0], text: plan.messages[i].content[0].text }] });
    if (restored?.text)
        input[index] = { ...input[index], content: [...input[index].content,
                { type: 'input_text', text: restored.text }] };
    const result = { ...body, input };
    const overhead = cost(result) + 96;
    if (overhead + reserve > window)
        throw Error('PCRE Responses window exceeded');
    const priorTurns = [];
    for (const m of observed.slice(0, -1)) {
        const text = m.content?.[0]?.text;
        if (!text?.trim() || text.length > 256)
            priorTurns.length = 0;
        else
            priorTurns.push(text);
    }
    const context = await client.call({
        op: 'context',
        project,
        task,
        current,
        query: current.slice(0, 256),
        window,
        reserve,
        overhead: Math.max(96, (managed.size ? cost({ ...result, tools: budgetTools }) + 96 : overhead) - cost(current) + 2),
        priorTurns: priorTurns.slice(-8),
        evidenceBudget: binding.evidenceBudget ?? 1024,
        supplied,
        toolReceipt: past.receipt,
        historyReceipt: restored ? restored.receipt : plan.generation
            ? { library, generation: plan.generation, mode: 'plan' }
            : undefined,
        opaqueExchange: exchange ? undefined : true,
        delivery: { history: 'search', tools },
    });
    const { stable, dynamic } = context.delivery;
    if (tools.some((t) => !stable.tools.some((approved) => isDeepStrictEqual(t, approved))))
        throw Error('PCRE unapproved tool');
    if (stable.system) {
        if (body.instructions != null && typeof body.instructions !== 'string')
            throw Error('PCRE invalid instructions');
        result.instructions = [body.instructions, stable.system].filter(Boolean).join('\n\n');
    }
    if (context.historyDecision?.clarification) {
        const user = input[index];
        input[index] = { ...user, content: [...user.content,
                { type: 'input_text', text: '\n\nPCRE 存在歧义。' + context.historyDecision.clarification }] };
    }
    else if (dynamic.references.length) {
        const user = input[index];
        input[index] = {
            ...user,
            content: [
                ...user.content,
                {
                    type: 'input_text',
                    text: '\n\nPCRE evidence only. ' + JSON.stringify(dynamic.references),
                },
            ],
        };
    }
    if (cost(result) + 96 + reserve > window)
        throw Error('PCRE Responses window exceeded');
    if (binding.archiveTools?.length) {
        const tail = input.slice(index + 1);
        const approved = tools.map(t => t.name).filter(name => binding.archiveTools.includes(name));
        await writeToolResults(client, { project, library, task }, approved, tail.filter((m) => m.type === 'function_call').map((m) => ({
            id: m.call_id, name: m.namespace ? m.namespace + '.' + m.name : m.name, args: m.arguments
        })), tail.filter((m) => m.type === 'function_call_output' && (!m.status || m.status === 'completed'))
            .map((m) => ({ id: m.call_id, output: m.output })), binding.onToolReceipt);
    }
    return result;
}
