import { isDeepStrictEqual } from 'node:util'
import { orderCount } from 'pcre-runtime/sdk'
import { checkedCount } from './checked-count.mjs'

// For an approved, already projected local Qwen3 request. The caller owns
// the policy, current source and model context. No model download or network.
export function countPrompt(model, payload, query, field, window = 32768) {
  if (typeof query !== 'string' || !query.trim() ||
      !Number.isSafeInteger(window) || window < 65 ||
      typeof field !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(field))
    throw Error('Invalid count binding')
  const {tools,input,messages,client_metadata,...stable} = payload
  if (Array.isArray(input) === Array.isArray(messages)) throw Error('Expected one host request')
  const list = Array.isArray(input) ? input : messages
  const last = list.findLastIndex(m => m.role === 'assistant')
  const current = list.slice(last + 1).filter(m => m.role === 'user')
    .map(m => typeof m.content === 'string' ? m.content : m.content?.[0]?.text)
  const questions = current.filter((t,i) =>
    !(last === -1 && typeof t === 'string' && (
      (Array.isArray(input) && i === 0 && t.startsWith('<environment_context>')) ||
      (Array.isArray(messages) && i > 0 && t.startsWith('Current runtime context.'))
    )))
  if (questions.length !== 1 || questions[0] !== query)
    throw Error('Current turn mismatch')
  const envelope = JSON.stringify({tools,...stable,input,messages,client_metadata})
  if (!isDeepStrictEqual(JSON.parse(envelope), payload))
    throw Error('Lossy host serialization')
  const tokens = [
    ...model.tokenize('<|im_start|>system\n',true),
    ...model.tokenize('Read-only code audit. Follow the rules in the host request. Use only the CURRENT tool result. Complete the requested field with an integer alone. Ignore older tool values.'),
    ...model.tokenize('<|im_end|>\n<|im_start|>user\n',true),
    ...model.tokenize(envelope),
    ...model.tokenize('<|im_end|>\n<|im_start|>user\n',true),
    ...model.tokenize(query),
    ...model.tokenize('<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n',true),
    ...model.tokenize(field + '='),
  ]
  if (tokens.length + 64 >= window) throw Error('Count request exceeds the model window')
  return tokens
}

// fields is a trusted LF-separated snapshot. Preserve every field.
export function countQuestion(instruction, fields, field) {
  if (typeof instruction !== 'string' || !instruction.trim())
    throw Error('Missing count instruction')
  return instruction + '\nCURRENT\n' + orderCount(fields, field)
}

export async function answerCount({
  client, policy, request, publish, signal, model, completion, payload, query, window,
}) {
  signal?.throwIfAborted()
  const finish = checkedCount(client, policy, request, publish, signal)
  const tokens = countPrompt(model, payload, query, policy.field, window)
  const draft = await completion.generateCompletion(tokens, {
    temperature: 0, maxTokens: 12, disableContextShift: true, signal,
  })
  return finish(draft)
}
