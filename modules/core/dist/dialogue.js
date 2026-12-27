import { z } from 'zod';
import { attributes, compact } from './attributes.js';
// Trusted project vocabulary. Ambiguous labels must never select the first row.
const label = z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[\p{L}\p{N}_.-]+$/u);
export const vocabulary = z.strictObject({
    subjects: z
        .array(z.tuple([label, label]))
        .max(256)
        .default([]),
    fields: z
        .array(z.tuple([label.max(24), label.max(24)]))
        .max(256)
        .default([]),
});
const pronoun = /^(?:请问|帮我查一下|那么|那)?(它|该项目|这个|那个|该服务|这个服务|这个项目|前者|后者)的/u;
const historical = /^(?:上周|上个月|去年|昨天|旧版|之前|以前|原来)(?:的)?(?:它|该项目|这个|那个|该服务|前者|后者)/u;
const short = /^(?:那么|那)?([\p{L}\p{N}_.-]{2,40})呢[?？。]?$/u;
const correction = /^(?:更正|纠正|说错了)[，, ]*(?:是|改成|应为)([\p{L}\p{N}_.-]{2,40})[。！!]?$/u;
const prefix = /^(?:(?:请问|请|麻烦|帮忙|帮我|给我|我想知道|告诉我|查询|查|一下|现在|目前|当前)\s*)+/u;
function unique(word, pairs) {
    const matches = new Set(pairs.filter(([a, b]) => a === word || b === word).map(([, b]) => b));
    return matches.size > 1 ? null : (matches.values().next().value ?? word);
}
function focus(field) {
    if (!field?.facts.length || field.facts.some((f) => f.joined))
        return;
    return {
        names: [...new Set(field.facts.map((f) => f.name))],
        keys: [...new Set(field.facts.map((f) => f.key))],
    };
}
// Reconstruct only the bounded, contiguous thread supplied by the host.
// A change of topic, unsupported history, or non-unique subject clears focus.
export function resolveQuestion(current, prior, aliases) {
    if (!aliases && !pronoun.test(current) && !short.test(current) && !historical.test(current))
        return current;
    const subjects = aliases?.subjects ?? [], fields = aliases?.fields ?? [];
    let topic;
    function resolve(text) {
        const q = text.trim();
        if (historical.test(q))
            return null;
        const match = q.match(pronoun);
        let query = q;
        if (match) {
            const ordinal = ['前者', '后者'].includes(match[1]);
            if (!topic || topic.names.length !== (ordinal ? 2 : 1))
                return null;
            query = topic.names[match[1] === '后者' ? 1 : 0] + '的' + q.slice(match[0].length);
        }
        else {
            const note = q.match(correction);
            if (note) {
                const name = unique(note[1], subjects);
                if (!name)
                    return null;
                topic = { names: [name], keys: topic?.keys ?? [] };
                return null;
            }
            const fragment = q.match(short)?.[1];
            if (fragment && !fragment.includes('的')) {
                const name = unique(fragment, subjects), key = unique(fragment, fields);
                const known = subjects.some((pair) => pair.includes(fragment));
                const property = fields.some((pair) => pair.includes(fragment)) ||
                    /(?:时间|日期|周期|期限|间隔|价格|额度|上限|地址|电话|费用|编号|容量|阈值|大小|状态|超时|方式|时长)$/u.test(fragment);
                if (!name || !key || (known && property))
                    return null;
                if (known) {
                    if (topic?.keys.length !== 1)
                        return null;
                    query = name + '的' + topic.keys[0] + '是多少？';
                }
                else if (property) {
                    if (topic?.names.length !== 1)
                        return null;
                    query = topic.names[0] + '的' + key + '是多少？';
                }
                else if (/^那/u.test(q) &&
                    !/(?:什么|多少|怎么|哪里|哪种|哪个|为何|为什么|几号|是啥)/u.test(fragment))
                    return null;
            }
            // Only consume a complete configured phrase after an exact subject.
            if (fields.length) {
                const body = compact(query)
                    .replace(prefix, '')
                    .replace(/[?。!]+$/u, '');
                const candidates = fields.filter(([a]) => body.endsWith(a) && body.length > a.length);
                const proposals = new Set();
                for (const [phrase, target] of candidates) {
                    const raw = body.slice(0, -phrase.length).replace(/的$/u, '');
                    const name = unique(raw, subjects);
                    if (!name)
                        return null;
                    if (subjects.some((pair) => pair.includes(raw)))
                        proposals.add(name + '的' + target + '是多少？');
                }
                if (proposals.size > 1)
                    return null;
                if (proposals.size)
                    query = [...proposals][0];
            }
        }
        const parsed = attributes(query);
        topic = focus(parsed);
        if (!topic || !parsed)
            return query;
        let changed = false;
        const canonical = [];
        for (const f of parsed.facts) {
            const n = unique(f.name, subjects), k = unique(f.key, fields);
            if (!n || !k)
                return null;
            changed ||= n !== f.name || k !== f.key;
            f.name = n;
            f.key = k;
            canonical.push(n + '的' + k);
        }
        topic = focus(parsed);
        if (!changed)
            return query;
        // Don't reinterpret a second request or a version qualifier as the same lookup.
        if (/[。?!？！\n]\s*\S/u.test(query) ||
            /(?:上周|上个月|去年|昨天|旧版|之前|以前|原来)/u.test(query))
            return null;
        const rewritten = canonical.join('，') + '分别是多少？' + (parsed.requireConstraint ? '同时保留限制。' : '');
        return rewritten.length <= 256 ? rewritten : null;
    }
    for (const turn of prior) {
        const previous = topic;
        const resolved = resolve(turn);
        if (resolved === null && (topic === previous || !correction.test(turn.trim())))
            topic = undefined;
    }
    return resolve(current);
}
