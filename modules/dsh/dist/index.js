import { installDelivery, route, taskId } from './delivery.js';
import { local } from '../../sdk/dist/index.js';
import { createHash, randomUUID } from 'node:crypto';
export { projectResponses } from './responses.js';
export const name = 'pcre-v2';
export const inject = ['agents', 'sessions', ...(process.env.PCRE_SEVEN_JSON ? ['llm'] : [])];
export function apply(ctx) {
    const client = local();
    ctx.provide('pcreV2', client);
    const library = (process.env.PCRE_SEVEN_JSON && JSON.parse(process.env.PCRE_SEVEN_JSON).archiveLibrary) || process.env.PCRE_LIBRARY;
    const lookup = process.env.PCRE_LOOKUP_JSON ? JSON.parse(process.env.PCRE_LOOKUP_JSON) : undefined;
    const delivery = process.env.PCRE_SEVEN_JSON &&
        process.env.PCRE_PROJECT &&
        installDelivery(ctx, client, process.env.PCRE_PROJECT, lookup);
    const tasks = new WeakMap();
    if (library) {
        ctx.on('session/event', (session, e) => {
            if (e.type === 'turn/start') {
                tasks.set(session, {
                    turn: e.data.turn,
                    users: [],
                    pending: tasks.get(session)?.pending ?? Promise.resolve(),
                });
                return;
            }
            const s = tasks.get(session);
            if (!s)
                return;
            if (e.type === 'user/message' &&
                e.data.role === 'user' &&
                ['user', 'user-rpc'].includes(e.data.source?.kind))
                s.users.push(e.data);
            if (e.type === 'assistant/message')
                s.last = e.data.message;
            if (e.type !== 'turn/end' || s.turn !== e.data.turn || !s.users.length)
                return;
            const messages = s.users.splice(0);
            if (e.data.reason.kind === 'completed' && s.last?.role === 'assistant')
                messages.push(s.last);
            for (const m of messages) {
                const body = m.content
                    .filter((b) => b.type === 'text')
                    .map((b) => b.text)
                    .join('');
                if (!body.trim())
                    continue;
                const source = session.id + '/' + s.turn + '/' + m.role;
                const event = createHash('sha256')
                    .update(source + '/' + m.id)
                    .digest('hex');
                s.pending = s.pending
                    .then(async () => {
                    if (delivery && process.env.PCRE_PROJECT)
                        await client.call({ op: 'archive', task: taskId(session.id), project: process.env.PCRE_PROJECT, role: m.role, event: taskId(JSON.stringify([m.id ?? s.turn, body])), body, library });
                    else
                        await client.call({ op: 'save', event, body, library, source });
                })
                    .catch(() => console.warn('PCRE archive failed'));
            }
        });
        ctx.on('session/flush', async (session) => {
            await tasks.get(session)?.pending;
        });
    }
    ctx.on('agent/pre-step', async ({ signal, agent }, next) => {
        const decision = await next();
        if (decision.kind !== 'enter' || signal.aborted)
            return decision;
        if (agent?.session)
            await tasks.get(agent.session)?.pending;
        if (delivery && agent?.options?.provider === route)
            return decision;
        const current = decision.messages
            .filter((m) => ['user', 'user-rpc'].includes(m.source?.kind))
            .slice(-1)
            .flatMap((m) => m.content)
            .map((b) => b.text)
            .filter(Boolean)
            .join('\n');
        if (!current || !process.env.PCRE_PROJECT)
            return decision;
        if (lookup && current.length > 256)
            return decision;
        const result = await client.call({
            op: 'context',
            task: agent?.session?.id ? taskId(agent.session.id) : undefined,
            lookup,
            project: process.env.PCRE_PROJECT,
            query: current.slice(0, 256),
            current,
            window: 8192,
            reserve: 1024,
        });
        const refs = result.parts.filter((p) => p.record);
        if (!refs.length || (lookup && result.evidence?.state !== 'ready'))
            return decision;
        const payload = lookup ? result.evidence.text : JSON.stringify(refs);
        return {
            kind: 'enter',
            messages: [
                ...decision.messages,
                {
                    id: randomUUID(),
                    role: 'user',
                    source: { kind: 'plugin', plugin: name, form: 'recall' },
                    content: [{ type: 'text', text: 'PCRE evidence only. ' + payload }],
                },
            ],
        };
    }, { prepend: true });
}
export { endProjectedTask, projectRequest } from './delivery.js';
export { readToolResult, toolMarker } from './continuity.js';
