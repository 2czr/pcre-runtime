// Named facts are matched against complete, authorized originals. A fuzzy
// match can locate a document but cannot establish its subject or its value.
const courtesy = /^(?:(?:请问|请|麻烦|帮忙|帮我|给我|我想知道|想知道|告诉我|提供|查询|确认|核实|核对|查看|查|一下|现在|目前|今天|当前)\s*)+/u;
const noun = /(?:号|码|标识|标记|口令|凭据|地址|电话|日期|时间|期限|结果|上限|费用|额度|限额|位置|状态|标签|金额|参数|名称|数值|字段|周期|配额|间隔|阈值|大小)$/u;
const end = /(?:分别|各自)?(?:为|是|有)?(?:哪(?:个|些)|什么|多少|几号|啥|几位|怎么填|哪一项)(?:呢|啊|呀)?$/u;
const simple = /^[\p{L}\p{N}_.-]{2,40}$/u;
const split = /以及|还有|和|与|、/u;
export function attributes(query) {
    const clauses = query
        .trim()
        .split(/[。?!？！\n]/u, 1)[0]
        .split(/[，,；;]/u)
        .flatMap(part => {
        const parts = part.split(split);
        return parts.length > 1 && parts.every(s => s.includes('的')) ? parts : [part];
    });
    const facts = [];
    for (const clause of clauses) {
        const q = clause.trim().replace(courtesy, '');
        const spoken = q.match(/^(.+?)(?:在用|使用|采用|用|走)(?:的)?(?:是)?(?:哪一个|哪个|什么|啥)(.+?)(?:呢|呀|啊)?$/u);
        const relation = q.match(/^(.+?)(?:(?:的|现在|目前|现行|当前|最新|办理时|有效|正在|在用|使用中)\s*)+(.+)$/u);
        const pair = spoken ?? relation;
        if (!pair) {
            // Without 的 there is no reliable subject boundary. Preserve the whole
            // phrase and require an exact match, even for a value-before-key claim.
            const phrase = q.replace(/(?:分别)?(?:是多少|是什么|是啥)(?:呢|啊|呀)?$/u, '');
            if (phrase !== q && simple.test(phrase) && phrase.length >= 4 && !/和|与|、/u.test(phrase))
                facts.push({ name: phrase.slice(0, 2), key: phrase.slice(2), joined: true });
            continue;
        }
        const names = pair[1]
            .trim()
            .split(split)
            .map((n) => n.trim());
        const tail = pair[2].trim().replace(/(?:呢|呀|啊)$/u, '');
        if (!names.every((n) => simple.test(n)))
            return;
        const labels = tail
            .replace(end, '')
            .split(split)
            .map((v) => v.trim().replace(/(?:最终|实际|当前|最新)(?:复核|确认|核对|核验|生效)?值$/u, ''))
            .filter((v) => !/(?:约束|限制|条件|注意事项)$/u.test(v));
        for (const key of labels) {
            if (!simple.test(key) ||
                key.length > 24 ||
                (!spoken && !end.test(tail) && !noun.test(key) && !/[?？]$/u.test(query.trim())))
                return;
            for (const name of names) {
                if (!facts.some((f) => f.name === name && f.key === key))
                    facts.push({ name, key });
                if (facts.length > 6)
                    return;
            }
        }
    }
    if (facts.length && facts.length <= 6)
        return { facts, requireConstraint: /约束|限制|注意事项|条件/u.test(query) };
}
const assignment = /^(?:(?:调整|修订|更正|更新|修改|变更|现行|最新|已确认|当前|目前|现)\s*)?(?:为|是|[:：=])\s*([^，,。；;\n]+)/u;
const invalid = /草稿|作废|旧版|待定|未设置|尚未|过期|预览|取消|未确认|未批准|未知|缺失|不详|暂无|待核实|未登记|未配置|假设|示例值|可能是|不是|并非|[?？]|是否|多少|什么|哪个|(?:吗|么|呢|吧)\s*$|^(?:null|undefined|unknown|pending)$/iu;
const confirmation = /^(?:最终|实际|最后|当前|最新)?(?:核对|确认|核验|生效|复核)值(?:为|是|[:：=])\s*(.+)$/u;
export const compact = (s) => s.normalize('NFKC').replace(/\s+/gu, '');
// Compare exact decimal magnitudes only for a field with explicit units.
// Codes, unitless values, mixed-case bits and leading-zero identifiers stay literal.
export function factIdentity(fact, value) {
    const literal = 'literal/' + value;
    if (/日期|交付日|截止日|到期日/u.test(fact.key)) {
        const match = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/u.exec(value) ?? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
        if (match) {
            const y = Number(match[1]), m = Number(match[2]), d = Number(match[3]);
            const date = new Date(Date.UTC(y, m - 1, d));
            if (date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d)
                return 'date/' + date.toISOString().slice(0, 10);
        }
    }
    if (/时间|时刻/u.test(fact.key) && !/等待|超时|耗时|间隔|时长/u.test(fact.key)) {
        const match = /^(\d{1,2})[时点](\d{1,2})分$/u.exec(value) ?? /^(\d{1,2}):(\d{2})$/u.exec(value);
        if (match && +match[1] < 24 && +match[2] < 60)
            return 'minute/' + (+match[1] * 60 + (+match[2]));
    }
    const m = /^(0|[1-9]\d{0,20})(?:\.(\d{1,12}))?([A-Za-z]+|毫秒|秒|分钟|小时)$/u.exec(value);
    if (!m)
        return literal;
    const duration = /时长|间隔|周期|延迟|超时|耗时|等待时间/u.test(fact.key);
    const bytes = /容量|大小|内存|存储空间/u.test(fact.key);
    if (duration === bytes)
        return literal;
    const factors = duration ?
        { ms: 1, 毫秒: 1, s: 1000, 秒: 1000, min: 60000, 分钟: 60000, h: 3600000, 小时: 3600000 } :
        { B: 1, KB: 1000, MB: 1000000, GB: 1000000000, KiB: 1024, MiB: 1048576, GiB: 1073741824 };
    if (!Object.hasOwn(factors, m[3]))
        return literal;
    const scaled = BigInt(m[1] + (m[2] ?? '').padEnd(12, '0')) * BigInt(factors[m[3]]);
    return (duration ? 'ms/' : 'bytes/') + scaled;
}
// Only collect qualifiers attached to a proven assignment. A field name
// such as 连接上限 or a different record's obligation is not a qualifier.
const qualifier = /^(?:仅限|仅可|仅能|只允许|只能|限于|限在|限用|禁止|严禁|不得|不准|不可|必须|须|应当|至少|最多|务必|需要|要求|允许|不允许|保留|注意事项|约束|限制|条件|待确认|尚待|未决|待审批|尚未|未批准)/u;
export function valuesFor(body, fact, constraints) {
    const name = compact(fact.name), key = compact(fact.key);
    const lines = body
        .split(/[\n。；;]/u)
        .map(compact)
        .filter(Boolean);
    const values = new Set();
    const accept = (s, index) => {
        if (!/[\p{L}\p{N}]/u.test(s) || invalid.test(s))
            return;
        values.add(s);
        if (!constraints)
            return;
        const inline = lines[index].split(/[,，]/u).slice(1);
        for (const clause of inline)
            if (qualifier.test(clause))
                constraints.add(clause);
        for (let j = index + 1; j < lines.length && qualifier.test(lines[j]); j++)
            constraints.add(lines[j]);
    };
    for (const [i, line] of lines.entries()) {
        if (!line.startsWith(name) || invalid.test(line))
            continue;
        let tail = line.slice(name.length).replace(/^的/u, '');
        let field = key;
        if (fact.joined) {
            const marker = line.slice(name.length).search(/的|采用|使用|启用|用/u);
            if (marker >= 0 && marker <= key.length - 2 && tail.startsWith(key.slice(0, marker))) {
                tail = line.slice(name.length + marker).replace(/^的/u, '');
                field = key.slice(marker);
            }
        }
        const inverted = tail.match(/^(?:当前|现行|目前|正在)?(?:采用|使用|启用|用)(.+)$/u)?.[1];
        if (inverted?.endsWith(field)) {
            const v = inverted.slice(0, -field.length).replace(/的$/u, '');
            if (/^[+-]?(?:\d+(?:\.\d+)?(?:[a-z%]+|毫秒|分钟|小时|秒|天|周|月|年|个|次|条|件)?|[a-z][\w.-]*)$/iu.test(v))
                accept(v, i);
        }
        if (!tail.startsWith(field))
            continue;
        const rest = tail.slice(field.length);
        const direct = rest.match(assignment)?.[1];
        if (direct)
            accept(direct, i);
        if (!direct &&
            !/^(?:的)?(?:说明|背景|记录|详情|[\p{Script=Han}]{1,6}(?:说明|背景|记录|详情))?$/u.test(rest))
            continue;
        // Multiple confirmations are independent claims until a new heading.
        // Cross prose only when it is an explicit neutral annotation.
        for (let j = i + 1; j < lines.length; j++) {
            const part = lines[j];
            const value = part.match(confirmation)?.[1];
            if (value) {
                accept(value, j);
                continue;
            }
            if (!/^(?:备注|说明|说明文字|背景|详情|补充说明)$/u.test(part))
                break;
        }
    }
    return values;
}
export const factLabel = (f) => f.name + (f.joined ? '' : '的') + f.key;
// Interpret conversational predicates only when a named, authorized heading
// supplies a unique field. Never infer a subject from a fuzzy neighbour.
const predicates = [
    [/费用|价钱|多少钱|收费|票价|价格/, /价|费用|金额|收费/],
    [/谁|联系人|找哪位/, /负责人|联系人|责任人|经办人/],
    [/联系方式|怎么联系|电话/, /电话|联系方式|热线/],
    [/在哪|在哪儿|哪里|怎么走|地址/, /地址|地点|位置/],
    [/多热|多冷|几度|多少度|温度/, /温度|水温|气温/],
    [/多快|时速|速度/, /限速|速度|速率/],
    [/入口|从哪.+进/, /入口|入场地点/],
    [/能装|装多少|容量|容纳/, /容量|容积|载量/],
    [/最多|最高|上限/, /上限|容量|限额|配额|限速|最大/],
    [/多久|多长时间|几天|间隔|每隔/, /间隔|周期|时长|期限|超时|有效期/],
    [/哪天|哪日|几号|日期/, /日期|时间/],
    [/几点|何时|什么时候/, /时间|时刻/],
    [/号码|编号|号$/, /编号|号码|序号/],
];
const words = (s) => s.replace(/开门|营业/gu, '开放').replace(/交货|交割/gu, '交付')
    .replace(/再试/gu, '重试').replace(/最后一班/gu, '末班').replace(/票价/gu, '门票价格')
    .replace(/每隔|一班|一次|应该|请问|用的|哪个|什么|多少|多久|几天|最多|最高|几点|从哪儿|在哪儿|哪天|是|的|呢|呀|吗|会/gu, '');
export function spokenRequest(query, docs) {
    const q = compact(query).replace(courtesy, '').replace(/[?。!]+$/u, '');
    if (q.length < 4 || !/谁|哪|几|多|如何|怎么|什么|联系|最高|最多|号$|[?？]/u.test(query))
        return;
    const options = new Map();
    for (const d of docs) {
        const heading = compact(d.part).match(/^([\p{L}\d_.-]{4,64}?)(?:为|是|:|=)/u)?.[1];
        if (!heading)
            continue;
        const boundary = heading.indexOf('的');
        for (let i = boundary >= 0 ? boundary : 2; i <= heading.length - 2; i++) {
            if (boundary >= 0 && i !== boundary)
                break;
            const name = heading.slice(0, i), key = heading.slice(i).replace(/^的/u, '');
            if (name.length < 2 || key.length < 2 || !q.includes(name) || /[\d]/u.test(key))
                continue;
            // A shorter substring cannot stand in for an explicitly named sibling.
            const rest = q.replace(name, '');
            if (/\d|分部|副本|分站|二号|三号|测试环境|生产环境/u.test(rest))
                continue;
            const p = words(rest), k = words(key);
            const shared = [...new Set(p)].filter(ch => k.includes(ch)).length;
            const matched = predicates.filter(([ask, label]) => ask.test(rest) && label.test(key)).length;
            if (!matched && shared < 2 && !(shared === 1 && p.length <= 2 && k.includes(p)))
                continue;
            if (!valuesFor(d.part, { name, key }).size)
                continue;
            const score = shared * 3 + matched * 2 + Number(rest.includes(key)) * 3 + Number(boundary >= 0);
            options.set(name + '/' + key, { name, key, score });
        }
    }
    const sorted = [...options.values()].sort((a, b) => b.score - a.score || b.name.length - a.name.length);
    const best = sorted[0];
    if (!best)
        return;
    if (sorted.some(o => o.score === best.score && o.name + o.key !== best.name + best.key))
        return { facts: [], requireConstraint: false };
    return { facts: [{ name: best.name, key: best.key }], requireConstraint: false };
}
// Only specialize a bare keyword when an indexed statement confirms its
// entire predicate. Broad navigation remains available for object names.
export function keywordRequest(query, docs) {
    if (!simple.test(query) || query.length < 4)
        return;
    const fact = { name: query.slice(0, 2), key: query.slice(2), joined: true };
    if (docs.some((d) => d.part.includes(fact.name) && valuesFor(d.part, fact).size))
        return { facts: [fact], requireConstraint: false };
}
// A complete short chunk can eliminate an unrelated sibling before the
// read bound. Long documents may split a confirmation across chunks.
export function locateFacts(facts, docs) {
    const indexed = docs.map((d) => ({ ...d, text: compact(d.part) }));
    const direct = new Map(), possible = new Map();
    for (const fact of facts) {
        const name = compact(fact.name), key = compact(fact.joined ? fact.key.slice(-2) : fact.key);
        const owners = new Set(indexed.filter((d) => d.text.includes(name)).map((d) => d.r));
        for (const d of indexed) {
            if (!owners.has(d.r) || !d.text.includes(key))
                continue;
            if (valuesFor(d.part, fact).size)
                direct.set(d.r, d.c);
            else if (!d.brief)
                possible.set(d.r, d.c);
        }
    }
    for (const [r, c] of possible)
        if (!direct.has(r))
            direct.set(r, c);
    return direct;
}
export function qualifyAttributes(request, rows, limit) {
    const chosen = new Set();
    const missing = [];
    const conflicts = [];
    let hasConstraint = false;
    for (const fact of request.facts) {
        const byValue = new Map();
        const qualifiers = new Map();
        for (const row of rows) {
            const rules = new Set();
            for (const value of valuesFor(row.body, fact, rules)) {
                const id = factIdentity(fact, value);
                if (!byValue.has(id))
                    byValue.set(id, row);
            }
            for (const rule of rules)
                if (!qualifiers.has(rule))
                    qualifiers.set(rule, row);
        }
        if (byValue.size !== 1) {
            missing.push(factLabel(fact));
            if (byValue.size > 1)
                conflicts.push({
                    key: factLabel(fact),
                    records: [...new Set([...byValue.values()].map((row) => row.r))],
                });
        }
        else if (qualifiers.size) {
            // Equivalent values can have different restrictions. Preserve the
            // complete authorized originals or report that the set cannot fit.
            hasConstraint = true;
            for (const row of qualifiers.values())
                chosen.add(row);
        }
        else
            chosen.add([...byValue.values()][0]);
    }
    const empty = (kind) => ({
        kind,
        rows: [],
        missing: request.facts.map(factLabel),
        conflicts,
    });
    if (conflicts.length)
        return empty('conflict');
    if (!chosen.size)
        return empty('insufficient');
    if (chosen.size > limit || (request.requireConstraint && !hasConstraint))
        return empty('incomplete');
    return { kind: missing.length ? 'partial' : 'attributes', rows: [...chosen], missing, conflicts };
}
