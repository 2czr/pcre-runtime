#!/usr/bin/env node
import { config, start } from './runtime.js';
const e = process.env;
const cfg = e.PCRE_BINDINGS
    ? {
        pg: e.PGPORT,
        port: e.PCRE_PORT ?? 43872,
        users: JSON.parse(e.PCRE_BINDINGS),
        control: e.PCRE_CONTROL_KEY
            ? { key: e.PCRE_CONTROL_KEY, password: e.PCRE_CONTROL_PASSWORD }
            : undefined,
    }
    : await config();
console.log(await start(cfg));
