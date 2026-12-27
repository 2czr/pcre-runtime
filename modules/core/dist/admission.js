import { tokens } from './workspace.js';
import { attributes, qualifyAttributes } from './attributes.js';
import { componentScope } from './scope.js';
export function fieldRequest(query) {
    const scope = componentScope(query);
    if (!scope)
        return attributes(query);
    // Only infer an attribute when the question explicitly identifies a field.
    // Broad component navigation and free text still use ordinary retrieval.
    const tail = query.slice(scope.index + scope[0].length).trim();
    const label = tail
        .split(/[，,。;；:：?？\n]/, 1)[0]
        .trim()
        .replace(/^(?:的|请查(?:看|询)?|查看|查询)\s*/u, '')
        .replace(/(?:为|是|有)?(?:多少|几|什么|哪个)(?:[\p{L}]{0,5})?$/u, '')
        .trim();
    if (!/^[\p{L}\d_.-]{2,40}$/u.test(label))
        return;
    return {
        label,
        owner: scope[1].toLowerCase(),
        env: scope[2].toLowerCase(),
        tool: /列出|读取|获取|调用|list\b|read\b/iu.test(tail),
    };
}
const file = /[\w.-]+(?:\/[\w.-]+)+\.[\w]+/g;
const unsupported = /(?:已删除|未给出|未提供|预览值|预览版|待定|未定|未设置|未确认|未生效|未批准|未配置|已作废|尚未|待确认|待审批|已取消|仅供参考|草稿|旧版|初稿|示例值|\b(?:draft|deprecated|unconfirmed|pending|obsolete|null|undefined|unknown)\b)/iu;
const literal = /(?:[:：=]|(?:确认|生效|实际|最终)?值(?:为|是)|设置为|配置为|为|是)\s*["']?(?:[+-]?\d+(?:\.\d+)?|[a-z][\w.-]*|[\p{Script=Han}]{1,16})/iu;
const scoped = (s, r) => {
    const found = componentScope(s);
    return found?.[1].toLowerCase() === r.owner && found[2].toLowerCase() === r.env;
};
function section(text, r) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((s) => scoped(s, r));
    if (start < 0)
        return '';
    const end = lines.findIndex((line, i) => i > start && componentScope(line) && !scoped(line, r));
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
}
function keyPresent(row, path, key, r) {
    const title = row.body.split(/\r?\n/, 1)[0].trim();
    if (title !== path && row.origin !== path)
        return false;
    const declared = componentScope(row.body);
    if (declared && !scoped(row.body, r))
        return false;
    const body = declared ? section(row.body, r) : row.body;
    if (unsupported.test(body))
        return false;
    const start = body.indexOf('{'), end = body.lastIndexOf('}');
    if (start >= 0 && end > start) {
        try {
            const obj = JSON.parse(body.slice(start, end + 1));
            return (Object.hasOwn(obj, key) &&
                ['string', 'number', 'boolean'].includes(typeof obj[key]) &&
                String(obj[key]).trim().length > 0);
        }
        catch {
            return false;
        }
    }
    return body.split(/\r?\n/).some((s) => {
        const pair = s.trim().split(/\s*[:=]\s*/, 2);
        return pair[0] === key && !!pair[1]?.trim();
    });
}
// A scope hit is a locator. Allow one complete proof: a direct value, an
// explicitly named file/key pair or a requested tool contract. No gold data.
export function qualify(request, rows, limit) {
    if ('facts' in request)
        return { ...qualifyAttributes(request, rows, limit), pointer: undefined };
    const pointers = [];
    for (const row of rows) {
        const body = section(row.body, request);
        const idx = body.toLowerCase().indexOf(request.label.toLowerCase());
        if (idx < 0)
            continue;
        const rest = body.slice(idx + request.label.length);
        const clause = rest.split(/[。；;\n]/, 1)[0];
        const before = body
            .slice(0, idx)
            .split(/[。；;\n]/)
            .at(-1);
        if (unsupported.test(clause) ||
            unsupported.test(before) ||
            /[？?]|是否|多少|什么|吗$/u.test(clause))
            continue;
        const path = clause.match(file)?.[0];
        if (path) {
            const key = clause.replace(path, '').match(/[a-z_][\w-]*/iu)?.[0];
            if (!key || limit < 2)
                continue;
            const ref = rows.find((other) => other.r !== row.r && keyPresent(other, path, key, request));
            if (ref)
                return { kind: 'linked', rows: [row, ref] };
            if (path.length <= 256)
                pointers.push({ row, path });
            continue;
        }
        if (request.tool &&
            /报告|工具|接口|report|tool/i.test(clause) &&
            /(?:字段|参数|key|field)\s*[:：]?\s*[a-z_][\w-]*/iu.test(clause))
            return { kind: 'tool-instruction', rows: [row] };
        // A detached confirmation can continue the current field, but must not
        // jump over another setting or a new section heading.
        let confirmation;
        for (const line of rest
            .split(/[。；;\n]/)
            .slice(1)
            .map((s) => s.trim())
            .filter(Boolean)) {
            if (/^(?:最终|实际|当前|已)?(?:确认|生效|最终|实际)值(?:为|是|[:：=])/u.test(line)) {
                confirmation = line;
                break;
            }
            if (/^(?:#|\[)|[:：=]|(?:上限|限制|配额|大小|数量|数|周期|时间|阈值|宽度|间隔|超时)$/u.test(line))
                break;
        }
        if (literal.test(clause.split(/[，,]/, 1)[0]) ||
            (confirmation && !unsupported.test(confirmation) && literal.test(confirmation)))
            return { kind: 'value', rows: [row] };
    }
    return {
        kind: 'insufficient',
        rows: [],
        pointer: pointers.length === 1 ? pointers[0] : undefined,
    };
}
export function usage(rows, limit) {
    const extra = rows.slice(limit);
    return {
        checked: rows.length,
        originalTokens: rows.reduce((s, r) => s + tokens(r.body), 0),
        extraRows: extra.length,
        extraTokens: extra.reduce((s, r) => s + tokens(r.body), 0),
    };
}
