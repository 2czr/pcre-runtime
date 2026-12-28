import { createHash } from 'node:crypto'

import { encode } from 'gpt-tokenizer/encoding/o200k_base'
const cost = value => encode(JSON.stringify(value), {disallowedSpecial:new Set()}).length
const sha = s => createHash('sha256').update(s).digest('hex')
const check = (ok, message) => { if (!ok) throw Error('PCRE ' + message) }

// A host-side integration for plain text turn/start and stateless Responses.
// All three inputs (binding, notices and original turn/start text) must be
// supplied by the trusted local host, never by the model or the HTTP payload.
export function compactedHistory(client, binding, projectResponses) {
  const { thread, project, library } = binding
  check([thread, project, library].every(x => typeof x === 'string' && x.length) &&
    typeof projectResponses === 'function', 'invalid history binding')
  binding = { ...binding }
  const scope = { project, library, task: sha(thread) }
  const records = [], approved = new Set(), seen = new Set(), turnIds = new Set()
  let offset = 0, pending, busy = false, closed = false, invalid = false

  const live = () => check(!closed && !invalid, 'inactive history')
  function begin(text, { excerptStart } = {}) {
    live()
    check(!busy && !pending && typeof text === 'string' && text.trim() &&
      text.length <= 32768 && !text.includes('\0') && Buffer.from(text).toString() === text,
    'invalid turn')
    // Only the host can declare a disposable source excerpt after a full line.
    if (excerptStart !== undefined) check(Number.isSafeInteger(excerptStart) &&
      excerptStart > 0 && text[excerptStart-1] === '\n' && text.slice(0,excerptStart).trim() &&
      text.slice(excerptStart).trim(), 'invalid excerpt boundary')
    pending = { digest: sha(text), text, excerptStart }
  }

  function notice({ method, params }) {
    if (closed || params?.threadId !== thread) return
    if (method === 'turn/started') {
      const id = params.turn?.id
      if (!pending || busy || pending.turnId || typeof id !== 'string' || !id.trim() || turnIds.has(id)) {
        invalid = true
        return
      }
      turnIds.add(id)
      pending.turnId = id
      return
    }
    if (params.item?.type !== 'contextCompaction' ||
      !['item/started', 'item/completed'].includes(method)) return
    const { turnId, item } = params
    if (!pending || busy || !turnId || turnId !== pending.turnId ||
      typeof item.id !== 'string' || !item.id.trim()) { invalid = true; return }
    const key = item.id
    if (method === 'item/started') {
      if (pending.started || pending.completed || seen.has(key)) invalid = true
      pending.started = key
      seen.add(key)
    } else {
      if (pending.started !== key || pending.completed) invalid = true
      pending.completed = true
    }
  }

  async function readTurn(index) {
    live()
    check(Number.isSafeInteger(index) && index >= 0 && index < records.length, 'unknown turn')
    const {record, version, digest} = records[index]
    const row = await client.call({op:'read', project, task:scope.task, record})
    live()
    check(row.r === record && row.v === version && row.l === library &&
      row.origin?.startsWith('pcre-archive/user/') && row.digest === digest &&
      typeof row.body === 'string' && sha(row.body) === digest, 'original mismatch')
    return row.body
  }

  async function projectRequest(body) {
    live()
    check(pending?.turnId && !busy && (!pending.started || pending.completed), 'turn not ready')
    busy = true
    try {
      check(Array.isArray(body?.input), 'missing inputs')
      body = structuredClone(body)
      const keys = [], positions = []
      const known = new Set(approved)
      known.add(pending.digest)
      for (const [pos,m] of body.input.entries()) {
        if (m?.role !== 'user' || !Array.isArray(m.content)) continue
        const texts = m.content.filter(b => b?.type === 'input_text' && typeof b.text === 'string')
        for (const b of texts) {
          const digest = sha(b.text)
          if (!known.has(digest)) continue
          check(m.content.length === 1 && (!m.type || m.type === 'message'), 'changed user turn')
          keys.push(digest)
          positions.push(pos)
        }
      }
      check(positions.length && positions.at(-1) === body.input.findLastIndex(m => m?.role === 'user'),
        'unbound current turn')
      const first = records.length + 1 - keys.length
      check(first >= offset && keys.at(-1) === pending.digest &&
        keys.slice(0,-1).every((key,i) => records[first+i].digest === key),
      'invalid history suffix')
      check(first === offset || pending.completed, 'unconfirmed history loss')
      // Check all evicted turns through the bound client. No archive content
      // is added to the request. Unknown host messages stay pinned as usual.
      for (let i = offset; i < first; i++) await readTurn(i)
      // A completed compaction can still leave too little headroom. Preserve
      // instructions and all host metadata. Never fold the current question.
      const shortened = []
      const input = body.input.slice()
      const reserve = Math.max(binding.reserve, body.max_output_tokens ?? 0)
      const fits = () => cost({...body,input}) + reserve + 96 <= binding.window
      if (pending.completed && !fits()) {
        for (let i=0; i<keys.length-1; i++) {
          const index = first+i, {excerptStart} = records[index]
          if (excerptStart === undefined) continue
          const pos = positions[i], message = input[pos], block = message.content[0]
          const original = await readTurn(index)
          check(original === block.text, 'excerpt mismatch')
          const text = original.slice(0,excerptStart) + '[PCRE archived source #' + (index+1) + ' ' + keys[i] + ']'
          if (cost(text) >= cost(original)) continue
          check(!known.has(sha(text)), 'ambiguous marker')
          input[pos] = {...message, content:[{...block,text}]}
          shortened.push(index)
          if (fits()) break
        }
        check(fits(), 'insufficient approved excerpts')
      }
      const omit = new Set(shortened)
      const turns = keys.filter((_,i) => !omit.has(first+i))
      const event = sha(JSON.stringify(['codex-user', records.length]))
      const rec = await client.call({op:'archive', ...scope, role:'user', event, body:pending.text})
      live()
      check(rec.verified && rec.record && rec.version && rec.digest === pending.digest, 'archive mismatch')
      const result = await projectResponses({...body,input}, client, {...binding, thread, project, library, turns})
      live()
      const dropped = first - offset
      records.push({record:rec.record, version:rec.version, digest:rec.digest, excerptStart:pending.excerptStart})
      approved.add(rec.digest)
      offset = first
      pending = undefined
      return {result, dropped, offset, shortened}
    } catch (error) {
      invalid = true
      throw error
    } finally {
      busy = false
    }
  }

  function close() {
    closed = true
    pending = undefined
    approved.clear()
    seen.clear()
    turnIds.clear()
    records.length = 0
  }
  return { begin, notice, projectRequest, readTurn, close }
}
