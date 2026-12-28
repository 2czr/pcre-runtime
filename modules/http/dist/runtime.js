import { Pool } from 'pg';
import { randomBytes } from 'node:crypto';
import { writeFile, readFile, open } from 'node:fs/promises';
import { bootstrap, createController, manage, Core, encoder, Monitor, backup, restore, provision, prefixPolicies, } from '../../core/dist/index.js';
import { gateway } from './index.js';
const secret = () => randomBytes(32).toString('base64url');
// Opt in only inside the Compose network. The published port stays on host loopback.
const container = process.env.PCRE_CONTAINER_NETWORK === '1';
const local = '127.0.0.1';
const port = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1024 || n > 65535)
        throw Error('Invalid port');
    return n;
};
function database(pg, user, password) {
    if (!password)
        throw Error('Missing database password');
    return new Pool({
        host: container ? 'postgres' : local,
        port: port(pg),
        database: 'pcre',
        user,
        password,
        connectionTimeoutMillis: 5000,
    });
}
const configPath = () => process.env.PCRE_CONFIG || 'pcre.local';
export async function config() {
    const cfg = JSON.parse(await readFile(configPath(), 'utf8'));
    port(cfg.port);
    port(cfg.pg);
    if (!Array.isArray(cfg.users) || !cfg.users.length || !cfg.control?.key || !cfg.control.password)
        throw Error('Invalid PCRE_CONFIG');
    return cfg;
}
export async function maintenance(action, file) {
    const pg = port(process.env.PGPORT);
    if (pg === 55438)
        throw Error('Reserved legacy port');
    const owner = database(pg, 'pcre', process.env.PGPASSWORD);
    try {
        if (action === 'backup') {
            if (!file)
                throw Error('Specify a new backup file');
            await writeFile(file, JSON.stringify(await backup(owner)), { flag: 'wx', mode: 0o600 });
            return { backup: true };
        }
        const archive = action === 'restore' ? JSON.parse(await readFile(file, 'utf8')) : null;
        const { rows } = await owner.query("SELECT current_setting('server_version_num')::integer AS v, NOT EXISTS (SELECT FROM pg_tables WHERE schemaname='public') AS empty");
        if (!rows[0].empty || Math.floor(rows[0].v / 10000) !== 16)
            throw Error('Require a fresh dedicated PostgreSQL 16 cluster');
        const users = ['dsh', 'codex'].map((harness) => ({
            login: 'v2_' + harness,
            harness,
            agent: harness,
            key: secret(),
            password: secret(),
            library: '',
        }));
        const control = { key: secret(), password: secret() };
        const cfg = { pg, port: port(process.env.PCRE_PORT ?? 43872), users, control };
        const fh = await open(configPath(), 'wx', 0o600);
        try {
            await fh.writeFile(JSON.stringify(cfg));
            await fh.sync();
        }
        finally {
            await fh.close();
        }
        await bootstrap(owner, archive ? [] : users);
        if (archive) {
            await restore(owner, archive);
            await provision(owner, users);
        }
        await createController(owner, control.password);
        const controller = database(pg, 'pcre_controller', control.password);
        try {
            if (!archive)
                for (const user of users) {
                    user.library = (await manage(controller, {
                        op: 'create',
                        harness: user.harness,
                        project: 'local',
                        topic: 'memory',
                    })).l;
                    await manage(controller, {
                        op: 'grant',
                        library: user.library,
                        login: user.login,
                        role: 'editor',
                        actions: ['read', 'write', 'retrieve', 'inject', 'compress', 'cross_reference'],
                    });
                }
            await writeFile(configPath(), JSON.stringify(cfg, null, 2));
            return { config: configPath(), restored: !!archive, grants: archive ? 0 : users.length };
        }
        finally {
            await controller.end();
        }
    }
    finally {
        await owner.end();
    }
}
export async function importBeta(file, login, library) {
    const cfg = await config();
    const actor = cfg.users.find((user) => user.login === login);
    if (!actor || !library || !file)
        throw Error('Specify a beta export, configured login and library');
    const json = JSON.parse(await readFile(file, 'utf8'));
    const rows = json.migration ? [json.migration] : json.records;
    if (json.version !== '0.1.0-beta.0' || !Array.isArray(rows) || !rows.length)
        throw Error('Expected 0.1.0-beta.0 records');
    const pool = database(cfg.pg, actor.login, actor.password);
    try {
        const ids = await new Core(pool).importLegacy(library, rows);
        return { imported: ids.filter((row) => !row.replayed).length, total: ids.length };
    }
    finally {
        await pool.end();
    }
}
// Optional operator-owned JSON, separate from the credentials in PCRE_CONFIG.
// Reject ambiguous bindings instead of replacing a configured project.
export function policyBindings(users, input) {
    try {
        if (!Array.isArray(input) || !input.length || input.length > users.length)
            throw Error();
        const bindings = users.map(user => ({ ...user }));
        const seen = new Set();
        for (const row of input) {
            if (!row || typeof row.login !== 'string' || seen.has(row.login) ||
                Object.keys(row).sort().join(',') !== 'login,policies' ||
                !Array.isArray(row.policies) || !row.policies.length)
                throw Error();
            const matches = bindings.filter(u => (u.login ?? u.user) === row.login);
            if (matches.length !== 1)
                throw Error();
            seen.add(row.login);
            const actor = matches[0];
            const policies = prefixPolicies.parse([...(actor.prefixPolicies ?? []), ...row.policies]);
            if (policies.some(p => p.requireRules && !p.rules.length))
                throw Error();
            actor.prefixPolicies = policies;
        }
        return bindings;
    }
    catch {
        throw Error('Invalid PCRE policy bindings');
    }
}
async function loadBindings(users) {
    const file = process.env.PCRE_POLICY_FILE;
    if (file === undefined)
        return users;
    try {
        const text = await readFile(file, 'utf8');
        return policyBindings(users, JSON.parse(text));
    }
    catch {
        throw Error('Cannot load PCRE_POLICY_FILE');
    }
}
export async function start(cfg, check = false) {
    const pools = [], bindings = new Map();
    const close = async () => {
        await Promise.all(pools.map((p) => p.end()));
    };
    try {
        const monitor = new Monitor(process.env.PCRE_ALERT_URL);
        const embed = process.env.PCRE_MODEL_DIR ? encoder(process.env.PCRE_MODEL_DIR) : undefined;
        async function connect(login, password, role) {
            const p = database(cfg.pg, login, password);
            pools.push(p);
            const ok = (await p.query("SELECT NOT rolsuper AND NOT rolbypassrls AND pg_has_role(current_user,$1::name,'member') AS ok FROM pg_roles WHERE rolname=current_user", [role])).rows[0].ok;
            if (!ok)
                throw Error('Invalid service account');
            return p;
        }
        for (const { login, user, key, password, prefixPolicies } of await loadBindings(cfg.users)) {
            if (!/^v2_[a-z0-9_]+$/.test(login ?? user) ||
                typeof key !== 'string' ||
                key.length < 32 ||
                bindings.has(key))
                throw Error('Invalid binding');
            const pool = await connect(login ?? user, password, 'pcre_app');
            bindings.set(key, new Core(pool, embed, monitor, prefixPolicies));
        }
        if (!bindings.size)
            throw Error('Missing bindings');
        const control = cfg.control;
        const controller = control
            ? await connect('pcre_controller', control.password, 'pcre_management')
            : null;
        const app = gateway(bindings, controller ? { timing: process.env.PCRE_TIMING === '1', key: control.key, monitor, manage: (x) => manage(controller, x) } : undefined);
        app.addHook('onClose', close);
        if (check) {
            await app.close();
            return { ok: true, accounts: bindings.size, control: !!controller };
        }
        for (const signal of ['SIGTERM', 'SIGINT'])
            process.once(signal, () => app.close());
        return await app.listen({ host: container ? '0.0.0.0' : local, port: port(cfg.port) });
    }
    catch (e) {
        await close();
        throw e;
    }
}
