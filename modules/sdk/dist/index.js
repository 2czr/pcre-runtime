import { Agent, request } from 'node:http';
// Keep loopback traffic independent of process-wide proxy configuration.
const loopback = new Agent({ keepAlive: true, maxFreeSockets: 8, timeout: 30000 });
export class Client {
    url;
    key;
    port;
    constructor(url, key) {
        this.url = url;
        this.key = key;
        const u = new URL(url);
        if (u.origin !== url || u.hostname !== '127.0.0.1' || u.protocol !== 'http:' || !key)
            throw Error('Expected loopback origin and key');
        this.port = Number(u.port || 80);
    }
    async call(data, onTimings) {
        // One request per action, including writes. Never retry or follow a redirect.
        // Node's HTTP agent reuses sockets, never policy decisions or credentials.
        const body = Buffer.from(JSON.stringify(data));
        const r = await new Promise((resolve, reject) => {
            const req = request({
                hostname: '127.0.0.1', port: this.port, path: '/v2/execute', method: 'POST', agent: loopback,
                headers: { authorization: 'Bearer ' + this.key, 'content-type': 'application/json', 'content-length': body.length },
                signal: AbortSignal.timeout(30000),
            }, res => {
                const chunks = [];
                res.on('error', reject);
                res.on('aborted', () => reject(Error('Incomplete PCRE response')));
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => {
                    if (!res.complete)
                        return reject(Error('Incomplete PCRE response'));
                    resolve({ status: res.statusCode ?? 0, timing: String(res.headers['server-timing'] ?? ''), body: Buffer.concat(chunks) });
                });
            });
            req.on('error', reject);
            req.end(body);
        });
        if (r.status >= 300 && r.status < 400)
            throw Error('PCRE redirect refused');
        const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(r.body));
        if (r.status < 200 || r.status >= 300)
            throw Object.assign(Error(result.error), { status: r.status });
        if (onTimings) {
            const header = r.timing;
            const values = header.matchAll(/(?:^|,)\s*(\w+);dur=([+-]?\d+(?:\.\d+)?)(?=\s*(?:,|$))/g);
            onTimings(Object.fromEntries(Array.from(values, (m) => [m[1], Number(m[2])])));
        }
        return result;
    }
}
export function local() {
    return new Client(process.env.PCRE_URL, process.env.PCRE_KEY);
}
export { orderCount, verifiedCount } from './count.js';
