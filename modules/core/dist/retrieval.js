import { componentScope } from './scope.js';
import { activeCache } from './cache.js';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
export const digest = (s) => createHash('sha256').update(s).digest('hex');
const concepts = [
    '酒店|宾馆',
    '宽带故障|网络连不上|网络故障|宽带连不上|网络不通|无法上网|上不了网|断网',
    '退房|离店',
    '游泳馆|泳池',
    '渡船|轮渡',
    '徒步|步道',
    '降雨|雨天|下雨',
    '闭馆|暂停开放|不开',
    '保证金|押金',
    '冷藏|低温',
    '保持|保存|保留',
    '租赁|出租',
    '报名|入学登记',
    '日志|运行记录',
    '间隔|每隔|一班',
    '发船|发航',
    '证件|身份证|户口簿',
    '早饭|早餐',
    '租车|租汽车',
    '发布|上线|发版|投产',
    '差旅|出差',
    '报销|费用申请',
    '发票|开票',
    '寄送|寄出|邮寄',
    '责任人|负责人|谁负责',
    '截止|结束|关闭',
    '交割|交货',
    '恢复|还原',
    '退费|退款',
    '备份|备存',
    '费用|收费|价格|多少钱|票价',
    '维护|检修|保养',
    '列车|火车',
    '电梯|升降机',
    '开放|开门|营业',
    '温度|多少度',
    '浇水|灌溉',
    '预约|挂号',
    '时间|何时|几点|啥时候|什么时候',
    '需要|必须|要求',
    '多长时间|多久',
    '电话|联系方式',
    '位置|地点|地址|哪里',
].map((s) => s.split('|'));
const normalize = (s) => s
    .toLowerCase()
    .normalize('NFKC')
    .replace(/请告诉我|麻烦|请问|帮我|查询|回忆一下|之前的|查找|^请|告诉我|能否|可不可以|[的呢吗呀啊？?！!。\s，,]/gu, '');
const substitutions = concepts.flatMap((g) => g.slice(1).map((w) => [w, g[0]]));
function foldNormalized(value) {
    let text = value.replace(/费用怎么申请|如何申请费用/g, '报销');
    for (const [term, canonical] of substitutions)
        if (text.includes(term))
            text = text.replaceAll(term, canonical);
    return text.replace(/哪天|哪日|什么时候|何时|多长时间|多久|几天|几点|什么时候|如何|怎么|可以|有无|允许|支持|是否|能不能|什么|要不要|多少|星期几/g, '');
}
const fold = (value) => foldNormalized(normalize(value));
const grams = (t) => new Set(Array.from(t.matchAll(/(?=([\p{L}\d]{2}))/gu), (m) => m[1]));
export function encoder(folder) {
    const file = resolve(folder, 'model.onnx'), vocab = readFileSync(resolve(folder, 'vocab.txt'));
    const bytes = readFileSync(file);
    if (digest(bytes) !== '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc' ||
        digest(vocab) !== '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c')
        throw Error('Unverified model');
    const mod = resolve(folder, 'node_modules/onnxruntime-node');
    const require = createRequire(import.meta.url);
    if (require(resolve(mod, 'package.json')).version !== '1.20.1')
        throw Error('ORT version mismatch');
    const ort = require(mod), v = new Map(vocab
        .toString()
        .split(/\r?\n/)
        .map((x, i) => [x, i]));
    const session = ort.InferenceSession.create(bytes, { intraOpNumThreads: 2, interOpNumThreads: 1 });
    return async (text) => {
        const cache = activeCache.getStore()?.vectors;
        const key = digest(text), old = cache?.get(key);
        if (old)
            return old;
        const ids = [
            101,
            ...(text.toLowerCase().match(/[a-z0-9]+|[^\s]/gu) ?? [])
                .slice(0, 126)
                .map((x) => v.get(x) ?? 100),
            102,
        ];
        const tensor = (a) => new ort.Tensor('int64', BigInt64Array.from(a, BigInt), [1, a.length]);
        const out = (await (await session).run({
            input_ids: tensor(ids),
            attention_mask: tensor(ids.map(() => 1)),
            token_type_ids: tensor(ids.map(() => 0)),
        })).last_hidden_state;
        const raw = Array.from(out.data.slice(0, out.dims[2]));
        const norm = Math.hypot(...raw);
        const vector = raw.map((x) => x / norm);
        if (!cache)
            return vector;
        if (cache.size >= 512)
            cache.delete(cache.keys().next().value);
        cache.set(key, vector);
        return vector;
    };
}
function coverage(keys, source) {
    let hits = 0;
    for (const k of keys)
        if (source.includes(k))
            hits++;
    return hits / Math.max(1, keys.size);
}
export function indexLabel(part) {
    const text = normalize(part);
    return { text, folded: foldNormalized(text) };
}
export async function rank(query, docs, embed) {
    const q = normalize(query), folded = fold(query), terms = grams(q), foldedTerms = grams(folded), codes = query.toLowerCase().match(/[a-z]+-\d+[\w-]*/g) ?? [];
    // Deployment questions often name a component followed by an environment.
    // Keep whole-name matches and explicit file references, never a prefix sibling.
    const scope = componentScope(query);
    const selected = new Set();
    if (scope) {
        const [, component, environment] = scope;
        for (const d of docs) {
            const words = d.part.toLowerCase().match(/[a-z][\w.-]*/g) ?? [];
            if (words.some((w) => w === component.toLowerCase()) &&
                d.part.toLowerCase().includes(environment.toLowerCase()))
                selected.add(d.r);
        }
        const paths = new Set(docs
            .filter((d) => selected.has(d.r))
            .flatMap((d) => d.part.match(/[\w.-]+(?:\/[\w.-]+)+\.[\w]+/g) ?? []));
        for (const d of docs)
            if (paths.has(d.part.split('\n', 1)[0]))
                selected.add(d.r);
    }
    const labels = docs.map((d) => d.label?.text ?? normalize(d.part));
    const anchored = labels.some((t) => q.length >= 4 && t.startsWith(q.slice(0, 3)));
    // Only prefixes of this query are consulted when checking shared headings.
    const headings = new Map();
    for (const label of labels)
        for (let n = 3; n <= Math.min(q.length, label.length, 16); n++) {
            const key = label.slice(0, n);
            if (!q.startsWith(key))
                break;
            if (!headings.has(key))
                headings.set(key, new Set());
            headings.get(key).add(label);
        }
    const requested = concepts.filter((g) => g.some((w) => q.includes(w)));
    // Cost terms alone cannot identify what a fee is for. Retain subject
    // bigrams so that unrelated receipts are not admitted solely for “收费”.
    const asksPrice = /费用|收费|价钱|价格|多少钱|票价|停车费/.test(q);
    const pricedSubject = asksPrice
        ? grams(fold(q.replace(/费用|收费|价钱|价格|多少钱|票价|怎么|多少|要花|需要|收取|开始/gu, '')))
        : null;
    const asksPetPolicy = /(?:携带|带上?|允许|禁止|可否)(?:小?[狗猫]|宠物)(?:入内|进场|进入|同行|去|$)/u.test(q);
    const queryVector = embed ? await embed(query) : null;
    const order = new Map(docs.map((d, i) => [d.r, i]));
    const scores = new Map();
    for (const [i, doc] of docs.entries()) {
        const text = labels[i];
        if (!scope && asksPetPolicy && !/宠物|狗|猫|犬|动物/u.test(text))
            continue;
        if (!scope && anchored && !text.startsWith(q.slice(0, 3)) && !text.includes(q))
            continue;
        if (codes.some((code) => !doc.part
            .toLowerCase()
            .match(/[a-z]+-\d+[\w-]*/g)
            ?.includes(code)))
            continue;
        const lexical = q.length > 0 && text.includes(q) ? 1 : 0;
        const normalized = doc.label?.folded ?? foldNormalized(text);
        const expanded = folded.length >= 2 && normalized.includes(folded);
        let shared = 0;
        for (let n = 3; n <= Math.min(q.length, 16) && text.startsWith(q.slice(0, n)); n++) {
            if ((headings.get(q.slice(0, n))?.size ?? 0) > 1)
                shared = n;
        }
        if (!scope && !lexical && shared >= 3) {
            const predicate = fold(q.slice(shared)).replace(/配备|提供|[有能带在要去是需最会让可的]/gu, '');
            const evidence = fold(text.slice(shared));
            if (predicate.length >= 2 && ![...predicate].some((ch) => evidence.includes(ch)))
                continue;
        }
        if (!lexical &&
            asksPrice &&
            (!/报销|费用|收费|价格|免费|元|块钱|收取|[\p{Script=Han}]费(?:用|$|[，。；])/u.test(doc.part) ||
                (pricedSubject?.size && !scope && !coverage(pricedSubject, normalized))))
            continue;
        const fraction = Math.max(coverage(terms, text), coverage(foldedTerms, normalized));
        const fuzzy = Math.max(fraction, doc.similarity);
        const supported = requested.filter((group) => group.some((w) => text.includes(w)));
        const alias = supported.length / Math.max(1, requested.length);
        let semantic = 0;
        if (queryVector && embed) {
            const vector = await embed(doc.part);
            semantic = queryVector.reduce((sum, n, i) => sum + n * vector[i], 0);
        }
        const channels = [];
        if (scope && selected.has(doc.r))
            channels.push('component');
        if (expanded)
            channels.push('normalized');
        if (lexical)
            channels.push('lexical');
        if (fuzzy >= 0.2)
            channels.push('fuzzy');
        if (semantic >= 0.61)
            channels.push('semantic');
        if ((alias === 1 && requested[0].includes(q)) || (supported.length >= 2 && alias >= 0.6))
            channels.push('alias');
        if (!channels.length)
            continue;
        const score = lexical * 2 + Number(expanded) + fuzzy + semantic + alias * 0.24;
        if (score > (scores.get(doc.r)?.score ?? 0))
            scores.set(doc.r, { score, c: doc.c, channels });
    }
    const primary = new Map(scores);
    for (const doc of docs) {
        const strength = Math.max(0, ...doc.related.map((r) => primary.get(r)?.score ?? 0));
        if (!strength)
            continue;
        const existing = scores.get(doc.r);
        if (existing?.channels.includes('relation'))
            continue;
        scores.set(doc.r, {
            score: (existing?.score ?? 0) + 0.18 * strength,
            c: existing?.c ?? doc.c,
            channels: [...(existing?.channels ?? []), 'relation'],
        });
    }
    return [...scores]
        .filter(([id]) => !scope || selected.has(id))
        .sort((a, b) => b[1].score - a[1].score || order.get(a[0]) - order.get(b[0]));
}
