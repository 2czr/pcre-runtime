import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { digest } from './retrieval.js';
import { activeCache } from './cache.js';
export const tokens = (s, observe) => {
    const sizes = activeCache.getStore()?.sizes;
    const key = digest(s), cached = sizes?.get(key);
    observe?.(cached !== undefined);
    if (cached !== undefined)
        return cached;
    const n = encode(s, { disallowedSpecial: new Set() }).length;
    if (!sizes)
        return n;
    if (sizes.size >= 512)
        sizes.delete(sizes.keys().next().value);
    sizes.set(key, n);
    return n;
};
export function compress(body, query, level) {
    const lines = body.split('\n');
    const runs = [];
    for (const line of lines) {
        const prev = runs.at(-1);
        if (prev && prev[0] === line)
            prev[1]++;
        else
            runs.push([line, 1]);
    }
    const compact = JSON.stringify(runs);
    const original = tokens(body);
    const variants = [{ method: 'original', text: body, used: original }];
    if (runs.length < lines.length)
        variants.push({ method: 'runs-v1', text: compact, used: tokens(compact) });
    if (level === 2) {
        // Omit only explicitly marked, non-operative small talk. All unclassified
        // material (including code, logs and lines without digits) stays verbatim.
        const terms = query.toLowerCase().match(/[a-z0-9-]+|[\u4e00-\u9fa5]{1,2}/gu) ?? [];
        // Labels such as 闲聊 can prefix instructions, withdrawals or decisions.
        // Accept only complete greetings, never arbitrary prose with a label.
        const greeting = /^(?:背景|日常)?(?:闲聊|闲谈|寒暄)(?:你好|您好|大家好|早上好|下午好|晚上好|谢谢|谢谢大家|多谢|再见|回头见|祝大家周末愉快|祝大家工作顺利)[。！!]*$/u;
        const kept = lines.filter((line) => !greeting.test(line) || terms.some((term) => line.toLowerCase().includes(term)));
        if (kept.length && kept.length < lines.length) {
            const text = kept.join('\n');
            variants.push({ method: 'extract-v1', text, used: tokens(text) });
        }
    }
    return { ...variants.sort((a, b) => a.used - b.used)[0], original, hash: digest(body) };
}
export function conflicts(rows) {
    const facts = new Map(), out = [];
    for (const row of rows)
        for (const sentence of row.body.split(/[。；\n]/u)) {
            const claim = sentence
                .replace(/不准|不可|不允许|禁止|不得/gu, '禁止')
                .replace(/准许|可以|允许/gu, '允许');
            const flag = claim.match(/^(.*?)(禁止|允许)(.+)$/);
            const kv = claim.match(/^(.{1,80}?)(?:为|是|=|：)(.{1,128})$/);
            if (!kv && !flag)
                continue;
            const key = (flag ? flag[1] + flag[3] : kv[1]).replace(/\s/g, '');
            const value = flag ? flag[2] : kv[2];
            const prior = facts.get(key);
            if (prior && prior.value !== value)
                out.push({ key, records: [prior.record, row.r] });
            else
                facts.set(key, { value, record: row.r });
        }
    return out;
}
export function workspace(x, hits, policies, observe) {
    const available = x.window - x.reserve - x.overhead;
    const parts = [];
    if (x.shared)
        parts.push({ role: 'shared', text: x.shared });
    const prefix = digest(JSON.stringify(parts));
    parts.push({ role: 'current', text: x.current });
    const size = () => tokens(JSON.stringify(parts), observe);
    const base = size();
    if (base > available)
        return null;
    const ceiling = Math.min(available, base + (x.evidenceBudget ?? available));
    const byLibrary = new Map(policies.map((p) => [p.l, p]));
    const charged = new Map();
    const picked = [], omitted = [], compressed = [];
    const ordered = hits
        .map((row) => ({ row, p: byLibrary.get(row.l) }))
        .sort((a, b) => b.p.priority - a.p.priority);
    const protectedFloors = new Map(ordered.map(({ p }) => [p.assigned, p.floor_tokens]));
    const deferred = [];
    const include = (item, protect) => {
        const { p, row } = item;
        const remaining = protect
            ? [...protectedFloors].reduce((n, [key, floor]) => key === p.assigned ? n : n + Math.max(0, floor - (charged.get(key) ?? 0)), 0)
            : 0;
        const before = charged.get(p.assigned) ?? 0;
        const raw = tokens(row.body);
        const levels = p.can_compress ? (raw >= p.threshold ? [1, 2] : [0, 1, 2]) : [0];
        const unseen = new Set();
        for (const level of levels) {
            const packed = level
                ? compress(row.body, x.query, level)
                : { text: row.body, method: 'original', used: raw };
            if (unseen.has(packed.method))
                continue;
            unseen.add(packed.method);
            const part = {
                role: 'reference',
                record: row.r,
                source: row.s,
                version: row.v,
                text: packed.text,
            };
            if (packed.method !== 'original')
                part.compression = packed.method;
            const cost = tokens(JSON.stringify(part));
            if (before + cost > p.cap)
                continue;
            parts.push(part);
            if (size() + remaining > ceiling) {
                parts.pop();
                continue;
            }
            charged.set(p.assigned, before + cost);
            picked.push(row);
            if (part.compression)
                compressed.push({ record: row.r, ...packed, hash: digest(row.body) });
            return true;
        }
        return false;
    };
    for (const item of ordered)
        if (!include(item, true))
            deferred.push(item);
    for (const item of deferred)
        if (!include(item, false))
            omitted.push(item.row.r);
    const gaps = (x.needs ?? [x.query]).filter((term) => !parts.some((p) => p.role === 'reference' && p.text.includes(term)));
    return {
        compressed,
        output: {
            task: x.task,
            parts,
            omitted,
            prefix,
            gaps,
            conflicts: conflicts(picked),
            usage: {
                available,
                used: size(),
                evidenceTokens: size() - base,
                partitions: Object.fromEntries(charged),
            },
        },
    };
}
