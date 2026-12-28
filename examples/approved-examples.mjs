import { createHash } from 'node:crypto'

const hash = value => createHash('sha256').update(value).digest('hex')
function check(ok, message) {
  if (!ok) throw Error('PCRE ' + message)
}
const text = v => typeof v === 'string' && v.length <= 32768 && v.trim() &&
  !v.includes('\0') && Buffer.from(v).toString() === v

// Only the operator supplies examples. Hash a canonical representation that
// cannot include arbitrary roles, tool calls or extra fields.
function snapshot(examples) {
  check(Array.isArray(examples) && examples.length > 0 && examples.length <= 64, 'invalid example set')
  const pairs = Array.from(examples, sample => {
    check(sample && Object.keys(sample).length === 2 &&
      Object.hasOwn(sample,'request') && Object.hasOwn(sample,'response'), 'invalid example')
    const { request, response } = sample
    check(text(request) && text(response), 'invalid example text')
    return { request, response }
  })
  check(new Set(pairs.map(p => p.request)).size === pairs.length, 'duplicate example')
  return pairs
}
export function exampleRule(instructions, examples) {
  check(text(instructions), 'invalid instructions')
  const rule = instructions + '\n\nApproved examples SHA-256: ' + hash(JSON.stringify(snapshot(examples)))
  check(text(rule), 'rule too large')
  return rule
}

function grams(value) {
  const units = Array.from(value.toLowerCase().replace(/\s+/gu, ' ').trim())
  if (units.length < 3) return new Set([units.join('')])
  const result = new Set()
  for (let i=2; i<units.length; i++) result.add(units[i-2] + units[i-1] + units[i])
  return result
}
function similarity(left, request) {
  const right = grams(request)
  let common = 0
  for (const g of right) if (left.has(g)) common++
  return common / (left.size + right.size - common)
}

// Bind this wrapper to a trusted host callback for ONE project and identity.
// Each dispatch must run the real projector, including its current grants.
// Never insert examples into the host transcript, archive, or managed tools.
export function withExamples({ project, instructions, examples, measure, window, reserve, limit = 1,
  harness = 'codex', hostInstructions = '' }) {
  const pairs = snapshot(examples)
  const rule = exampleRule(instructions, pairs)
  check(['codex','dsh'].includes(harness) && (hostInstructions === '' || text(hostInstructions)),
    'invalid host binding')
  const dsh = harness === 'dsh'
  const field = dsh ? 'system' : 'instructions'
  const list = dsh ? 'messages' : 'input'
  const expected = (dsh ? [rule,hostInstructions] : [hostInstructions,rule]).filter(Boolean).join('\n\n')
  check(typeof project === 'function' && typeof measure === 'function' &&
    Number.isSafeInteger(limit) && limit >= 1 && limit <= 8 &&
    Number.isSafeInteger(window) && Number.isSafeInteger(reserve) &&
    reserve >= 1 && reserve < window, 'invalid example binding')
  return async function dispatch(body) {
    check((body?.[field] ?? '') === hostInstructions, 'changed host instructions')
    const result = await project(body)
    check(result?.[field] === expected, 'example rule missing or changed')
    // Keep an AbortSignal local to its host. It is not serialized to the model.
    const {signal,...wire} = result
    const projected = structuredClone(wire)
    const input = projected[list]
    const output = projected[dsh ? 'maxTokens' : 'max_output_tokens'] ?? reserve
    check(!projected.previous_response_id && !projected.conversation &&
      Array.isArray(input) && Number.isSafeInteger(output) && output > 0, 'invalid projection')
    const last = input.findLast(m => m?.role === 'user')
    const current = last?.content?.[0]
    check(current?.type === (dsh ? 'text' : 'input_text') && text(current.text), 'missing current question')
    const query = grams(current.text)
    const ranked = pairs.map(p => ({ ...p, score:similarity(query,p.request) }))
      .filter(p => p.score > 0).sort((a,b) => b.score - a.score).slice(0,limit)
    const available = window - Math.max(reserve,output)
    // The host measures the complete serialized request with its own tokenizer.
    // Drop whole optional pairs, never part of a question or a mandatory rule.
    for (;;) {
      const prefix = ranked.slice().reverse().flatMap(({ request,response }) => dsh ? [
        { role:'user', content:[{type:'text',text:request}] },
        { role:'assistant', content:[{type:'text',text:response}] },
      ] : [
        { role:'user', content:[{type:'input_text',text:request}] },
        { role:'assistant', content:[{type:'output_text',text:response}] },
      ])
      const candidate = { ...projected, [list]:[...prefix,...input] }
      const used = await measure(structuredClone(candidate))
      check(Number.isSafeInteger(used) && used > 0, 'invalid request measurement')
      if (used <= available) return signal === undefined ? candidate : {...candidate,signal}
      check(ranked.length, 'request exceeds window')
      ranked.pop()
    }
  }
}
