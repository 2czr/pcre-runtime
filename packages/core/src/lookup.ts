import { z } from 'zod'
import type { PoolClient } from 'pg'
import { tokens } from './workspace.js'
import { valuesFor, factIdentity } from './attributes.js'

// A caller can declare a single field of a business object for an entire task.
// No per-question answers, object names, IDs or alternative answers are accepted.
const label = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\p{L}\p{N}_ .-]+$/u)
export const lookupSchema = z.strictObject({
  subjectType: label,
  field: label,
  kind: z.enum(['identifier', 'literal']).default('literal'),
})
type Contract = z.infer<typeof lookupSchema>
type RecordRow = { r: string; v: string; s: string; l: string; body: string; digest: string }
type State = 'ready' | 'unresolved' | 'ambiguous' | 'budget'
type Check = {
  state: State
  subject: string
  field: string
  expression: string
  matches: RecordRow[]
  counts: {
    searches: number
    initialHits: number
    verificationQueries: number
    originalsRead: number
    fallback: number
    recoveredOutsideTopK: number
  }
}
const normalize = (v: string) => v.normalize('NFKC').trim().toLocaleLowerCase('zh-CN')
const clean = (v: string) => normalize(v).replace(/\s+/gu, '')
const separates =
  /(?:^|[\s，。！？；：,.!?:;、（(“「『【\[]|的|在|到|向|为|请|查|问|看|去|给|要|从|是|和|跟|与|及|或|我|目前|当前|关于|核实|查询|一下|现在|确认|请问|本次|今天|这次|这家|那个|咱们|我们|只要|帮忙|麻烦|提供|想知道|告诉我|帮我|查找|看一下)$/u
function mentions(query: string, subject: string) {
  const text = normalize(query),
    name = normalize(subject)
  const at = text.indexOf(name)
  return at >= 0 && separates.test(text.slice(0, at))
}
// This is a high-precision, single-property mode. Every content word has to be
// covered by the subject, the requested property or a member of the same family.
// Unknown modifiers stay unresolved rather than being guessed from a nearby number.
const families = [
  ['交付', '交割', '交接', '移交', '交货'],
  ['登记', '注册', '备案'],
  ['支付', '付款', '缴费'],
  ['报运', '发货', '发运'],
  ['预订', '预约', '预定'],
]
// Let standalone 请 and 给 compose with 给我. Matching 请给 first would
// leave a stray pronoun and reject an otherwise complete expression.
const modifiers =
  /[\p{P}\s]|请问|请查|查找|查询|给我|帮我|告诉我|核实|确认|提供|看一下|一下|想知道|轮到|现在|目前|今天|当前|现行|有效|最新|最近|最后|生效|仍然|当下|后来|到底|这次|本次|改为|改成|更新|修改|调整|变更|修订|沿用|继续|采用|使用|照抄|旧版|新版|之前|以前|上次|那张|这张|哪个|哪一个|多少|什么|怎么|应该|需要|可以|填写|填报|办理|准备|[的了是有为要请查问给到从在向去用把该办应报填写看呢吗呀啊单别勿不原旧新]/gu
// Consume whole conversational qualifiers only. Unrecognized content (e.g.
// personal, financial or contact fields) must survive and block injection.
const discourse =
  /办理时|使用时|填写时|登记时|提交时|按(?:照)?(?:最新|现行|当前)(?:通知|公告|规定)|以(?:最后一次|最新|当前|现行)为准|(?:别|不要)(?:带|用|报|填)(?:已)?(?:作废|失效|过期)的?|(?:怕|避免|别)(?:填|写|报|抄)错|咱们|我们|我(?=想知道|应该|该|需要|可以|要)|只要|麻烦|帮忙|能用|可用|凭单上|单据上|凭证上|是啥|啥|照填|抄录/gu
const identifiers =
  /(?:单据|单|流水|凭证|序列|参考)号(?:码)?|(?:多少|几|哪(?:个|一)?)号(?:码)?|号码|哪(?:一)?[一二三四五六七八九十\d]+位|(?:哪个|什么|哪串|那串)(?:数字|编码|代码|数)|(?:哪|几)[一二三四五六七八九十\d]*个数|\b(?:id|number|code)\b/iu
function expression(query: string, subject: string, contract: Contract) {
  const q = clean(query).replace(clean(subject), ' ')
  const field = clean(contract.field)
  const literal = q.includes(field)
  const stem = field.replace(/(?:编码|编号|号码|代码|单号|序列号|代号|id)$/iu, '')
  const terms =
    contract.kind === 'identifier' && stem.length >= 2
      ? (families.find((f) => f.includes(stem)) ?? [stem])
      : []
  const abbreviated = terms
    .flatMap((t) => ['码', '编号', '代码'].map((s) => t + s))
    .find((w) => q.includes(w))
  const form = literal
    ? field
    : contract.kind === 'identifier'
      ? (abbreviated ?? q.match(identifiers)?.[0])
      : ''
  if (!form) return ''
  let rest = q.replace(form, ' ')
  if (contract.kind === 'identifier') {
    for (const term of terms) rest = rest.replaceAll(term + '时', ' ').replaceAll(term, ' ')
    rest = rest.replace(discourse, ' ')
  }
  return rest.replace(modifiers, '') === '' ? (literal ? contract.field : form) : ''
}
export async function verifyLookup(
  c: PoolClient,
  contract: Contract,
  question: string,
  libraries: string[],
  initial: string[],
  verify: (row: RecordRow) => RecordRow,
): Promise<Check> {
  const counts = {
    searches: 1,
    initialHits: initial.length,
    verificationQueries: 0,
    originalsRead: 0,
    fallback: 0,
    recoveredOutsideTopK: 0,
  }
  const result: Check = {
    state: 'unresolved',
    subject: '',
    field: contract.field,
    expression: '',
    matches: [],
    counts,
  }
  if (!libraries.length) return result
  // The same transaction already holds the routed library locks. The second statement
  // rechecks current permissions, tombstones (RLS), validity, and successors. It can
  // recover a matching authorized original even if a noisy top-K missed it.
  counts.verificationQueries++
  const { rows } = await c.query<RecordRow>({
    name: 'pcre-lookup-current-v2',
    text: `SELECT live.r,live.s,live.v,live.l,live.body,live.digest
    FROM original live
    WHERE live.l=ANY($1::text[])
      AND live.origin NOT LIKE 'pcre-archive/%'
      AND live.l IN (SELECT accessible('retrieve'))
      AND live.l IN (SELECT accessible('inject'))
      AND live.valid_from<=now() AND (live.valid_until IS NULL OR live.valid_until>now())
      AND live.r NOT IN (SELECT superseded_records($1::text[]))
      AND strpos(live.body,$2)>0 AND strpos(live.body,$4)>0
      AND char_length(split_part(live.body,$4,1)) BETWEEN 1 AND 128
      AND strpos(lower(normalize($3,NFKC)),lower(normalize(btrim(split_part(live.body,$4,1)||$4),NFKC)))>0
    ORDER BY live.l,live.created,live.r LIMIT 31`,
    values: [libraries, contract.field, question, contract.subjectType],
  })
  counts.originalsRead = rows.length
  const original = rows.map(verify)
  const found = new Map<string, RecordRow>()
  const subjects = new Set<string>()
  for (const row of original) {
    const at = row.body.indexOf(contract.subjectType)
    const subject = row.body.slice(0, at + contract.subjectType.length).trim()
    if (
      !subject.endsWith(contract.subjectType) ||
      subject === contract.subjectType ||
      !mentions(question, subject)
    )
      continue
    for (const value of valuesFor(row.body, { name: subject, key: contract.field })) {
      subjects.add(subject)
      const id=contract.kind==='identifier'?value:factIdentity({name:subject,key:contract.field},value)
      if (!found.has(id)) found.set(id, row)
    }
  }
  if (rows.length > 30 || subjects.size > 1 || found.size > 1) {
    result.state = 'ambiguous'
    counts.fallback = 1
    return result
  }
  const subject = [...subjects][0]
  const row = [...found.values()][0]
  if (!row || !subject) {
    counts.fallback = 1
    return result
  }
  const word = expression(question, subject, contract)
  counts.fallback = Number(word !== contract.field || !initial.includes(row.r))
  if (!word) return result
  counts.recoveredOutsideTopK = Number(!initial.includes(row.r))
  return { ...result, state: 'ready', subject, expression: word, matches: [row] }
}
export function renderLookup(
  check: Check,
  parts: { role: string; text: string; record?: string; compression?: string }[],
  available: number,
  evidenceBudget?: number,
) {
  const empty = (state: State) => ({
    state,
    text: '[]',
    citations: [],
    injectedTokens: tokens('[]'),
    counts: check.counts,
  })
  if (check.state !== 'ready') return empty(check.state)
  const row = check.matches[0]
  const ref = parts.find((p) => p.record === row.r)
  // Never smuggle an omitted, extracted or compressed raw text through a second field.
  if (!ref || ref.compression || ref.text !== row.body) return empty('budget')
  const text = JSON.stringify([
    {
      引用: 'R1',
      对象: check.subject,
      现行字段: check.field,
      ...(check.expression !== check.field ? { 查询用语: check.expression } : {}),
      原文: ref.text,
    },
  ])
  const nonRefs = parts.filter((p) => !p.record)
  const rendered = tokens(JSON.stringify([...nonRefs, { role: 'reference', text }]))
  if (
    rendered > available ||
    (evidenceBudget !== undefined && rendered - tokens(JSON.stringify(nonRefs)) > evidenceBudget)
  )
    return empty('budget')
  return {
    state: check.state,
    text,
    counts: check.counts,
    injectedTokens: tokens(text),
    citations: [{ ref: 'R1', record: row.r, source: row.s, version: row.v, digest: row.digest }],
  }
}
