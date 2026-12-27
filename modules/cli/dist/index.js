#!/usr/bin/env node
import { config, maintenance, start, importBeta } from '../../http/dist/index.js';
import { Client, local } from '../../sdk/dist/index.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
async function main() {
    const [cmd, arg] = process.argv.slice(2);
    if (!cmd || cmd === '--help')
        return 'pcre-cli init | doctor | start | accept | backup <file> | restore <file> | import-beta <file> <login> <library> | call <JSON or @file>\nUse PCRE_CONFIG for the local service. Maintenance needs PGPORT and PGPASSWORD. Call uses PCRE_URL and PCRE_KEY.';
    if (cmd === 'import-beta')
        return importBeta(arg, process.argv[4], process.argv[5]);
    if (cmd === 'call')
        return local().call(JSON.parse(arg.startsWith('@') ? await readFile(arg.slice(1), 'utf8') : arg));
    if (cmd === 'init' || cmd === 'backup' || cmd === 'restore')
        return maintenance(cmd, arg);
    if (!['start', 'doctor', 'accept'].includes(cmd))
        throw Error('Unknown command');
    const cfg = await config();
    if (cmd !== 'accept')
        return start(cfg, cmd === 'doctor');
    const url = 'http://127.0.0.1:' + cfg.port;
    const actor = cfg.users[0], client = new Client(url, actor.key);
    const admin = async (x) => {
        const res = await fetch(url + '/v2/control', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + cfg.control.key },
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
            body: JSON.stringify(x),
        });
        if (!res.ok)
            throw Error('Control rejected');
        return (await res.json());
    };
    const project = 'accept-' + randomUUID();
    const { l: library } = await admin({
        op: 'create',
        project,
        topic: 'check',
        harness: actor.harness,
    });
    const permission = { login: actor.login, library };
    const query = { op: 'search', query: '白桦仓库', project };
    const context = { ...query, op: 'context', current: '交割时间', window: 512 };
    const body = '白桦仓库周四交割。';
    let record;
    try {
        await admin({
            op: 'grant',
            ...permission,
            role: 'editor',
            actions: ['read', 'write', 'retrieve', 'inject'],
        });
        record = (await client.call({ op: 'save', library, event: 'first', source: 'cli', body }))
            .record;
        assert.equal((await client.call({ op: 'read', record })).body, body);
        assert.equal((await client.call(query)).hits[0].r, record);
        assert.ok((await client.call(context)).parts.some((x) => x.record === record && x.text === body));
    }
    finally {
        await admin({ op: 'revoke', ...permission });
    }
    await assert.rejects(client.call({ op: 'read', record }), { status: 404 });
    assert.equal((await client.call(query)).hits.length, 0);
    assert.ok(!(await client.call(context)).parts.some((x) => x.record));
    return { project, record, read: true, search: true, injected: true, revoked: true };
}
try {
    const result = await main();
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
}
catch (e) {
    const err = e.code ?? e.status ?? (e instanceof SyntaxError ? 'INVALID_INPUT' : e.message);
    console.error('PCRE command failed', String(err).slice(0, 120));
    process.exitCode = 1;
}
