import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import { Fault } from '../../core/dist/index.js';
export function gateway(bindings, control) {
    const app = Fastify({ bodyLimit: 1100000 });
    if (control) {
        for (const [url, file, type] of [
            ['/', 'console.html', 'text/html'],
            ['/console.js', 'console.js', 'text/javascript'],
        ]) {
            const content = readFileSync(new URL(file, import.meta.url), 'utf8');
            app.get(url, async (_, reply) => reply
                .header('Cache-Control', 'no-store')
                .header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
                .type(type + '; charset=utf-8')
                .send(content));
        }
        if (control.key.length < 32 || bindings.has(control.key))
            throw Error('Independent admin key required');
        const allowed = (auth) => auth === 'Bearer ' + control.key;
        app.get('/metrics', async (req, reply) => allowed(req.headers.authorization)
            ? control.monitor.snapshot()
            : reply.code(401).send({ error: 'UNAUTHORIZED' }));
        app.post('/metrics/label', async (req, reply) => {
            if (!allowed(req.headers.authorization))
                return reply.code(401).send({ error: 'UNAUTHORIZED' });
            const x = req.body;
            if (!Array.isArray(x?.ranked) ||
                x.ranked.length > 5 ||
                !x.ranked.every((r) => typeof r === 'string') ||
                !x.expected ||
                typeof x.expected !== 'string')
                return reply.code(400).send({ error: 'INVALID_LABEL' });
            control.monitor.label(x.ranked.includes(x.expected));
            return control.monitor.snapshot();
        });
        if (control.manage)
            app.post('/v2/control', async (req, reply) => {
                if (!allowed(req.headers.authorization))
                    return reply.code(401).send({ error: 'UNAUTHORIZED' });
                try {
                    return await control.manage(req.body);
                }
                catch {
                    return reply.code(409).send({ error: 'CONTROL_REJECTED' });
                }
            });
        app.addHook('onResponse', async (req, reply) => {
            if (req.url === '/v2/execute')
                control.monitor.observe(reply.statusCode, reply.elapsedTime, req.metrics);
        });
    }
    app.get('/health', async () => ({ ok: true }));
    app.post('/v2/execute', async (req, reply) => {
        const auth = req.headers.authorization;
        const core = auth?.startsWith('Bearer ') ? bindings.get(auth.slice(7)) : undefined;
        if (!core)
            return reply.code(401).send({ error: 'UNAUTHORIZED' });
        try {
            const durations = {};
            const result = await core.execute(req.body, durations);
            if (control?.timing)
                reply.header('Server-Timing', Object.entries(durations).map(([key, ms]) => key + ';dur=' + ms.toFixed(4)).join(', '));
            req.metrics = result;
            return result;
        }
        catch (e) {
            if (e instanceof Fault)
                return reply.code(e.status).send({ error: e.message });
            if (e.name === 'ZodError')
                return reply.code(400).send({ error: 'INVALID_INPUT' });
            if (e.code === '42501')
                return reply.code(403).send({ error: 'FORBIDDEN' });
            if (['23505', '23503'].includes(e.code))
                return reply.code(409).send({ error: 'CONFLICT' });
            return reply.code(500).send({ error: 'UNAVAILABLE' });
        }
    });
    return app;
}
export { start, maintenance, config, importBeta, policyBindings } from './runtime.js';
