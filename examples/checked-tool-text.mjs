import { createHash } from 'node:crypto'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const isDigest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const isId = s => typeof s === 'string' && /^[\p{L}\p{N}_.-]{1,100}$/u.test(s)
const isLine = s => typeof s === 'string' && s.length <= 1024 && s.trim().length > 0 &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)

// An explicit, deterministic host tool result. All arguments except the
// optional draft are bound by the host. The sink must render inert text.
export function checkedToolText(client, policy, request, publish, signal) {
  const { project, task, library, ruleHash, read, field, allow } = policy
  const { source, expectedDigest, event } = request
  if (![project, task, library, event].every(isId) || !isLine(source) ||
      !isDigest(ruleHash) || !isDigest(expectedDigest) || !isId(field) ||
      !Array.isArray(allow) || !allow.includes(field) ||
      typeof read !== 'function' || typeof publish !== 'function') throw Error('Invalid tool binding')

  const authorize = async () => {
    signal?.throwIfAborted()
    const query = 'Read approved text ' + field + ' from snapshot ' + expectedDigest
    const view = await client.call({ op: 'context', project, task, query, current: query,
      window: 4096, delivery: { history: 'none' } })
    const system = view?.delivery?.stable?.system
    if (typeof system !== 'string' || !system.trim() || sha(system) !== ruleHash ||
        view.historyDecision?.searches !== 0) throw Error('Unapproved policy')
  }
  const inspect = async () => {
    signal?.throwIfAborted()
    // read must revalidate current source access and revision every time.
    const bytes = await read(source)
    if (!Buffer.isBuffer(bytes) || bytes.length > 196608 || sha(bytes) !== expectedDigest)
      throw Error('Changed tool snapshot')
    const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const data = JSON.parse(raw)
    if (!data || Object.getPrototypeOf(data) !== Object.prototype ||
        JSON.stringify(data) !== raw || !Object.hasOwn(data, field) || !isLine(data[field]))
      throw Error('Invalid tool text')
    return data[field]
  }
  let used = false
  return async function finish(draft) {
    if (used) throw Error('Turn already consumed')
    used = true
    if (draft !== undefined && typeof draft !== 'string') throw TypeError('Expected a text draft')
    await authorize()
    const text = await inspect()
    const body = JSON.stringify({ source, sha256: expectedDigest, field, text, ruleHash })
    signal?.throwIfAborted()
    const receipt = await client.call({ op: 'archive', role: 'tool', project, task, library, event, body })
    if (receipt?.verified !== true || ![receipt.record, receipt.version, receipt.source].every(isId) ||
        receipt.digest !== sha(body)) throw Error('Invalid tool receipt')
    const { record, version, source: sourceId, digest } = receipt
    if (await inspect() !== text) throw Error('Changed tool text')
    const saved = await client.call({ op: 'read', project, task, record })
    if (saved?.l !== library || saved.r !== record || saved.v !== version || saved.s !== sourceId ||
        saved.body !== body || saved.digest !== digest) throw Error('Tool archive mismatch')
    await authorize()
    signal?.throwIfAborted()
    await publish(text)
    return {
      draftStatus: draft === undefined ? 'omitted' : draft === text ? 'matched' : 'corrected',
      evidence: { project, task, library, record, version, sourceId, digest, ruleHash, field, source, expectedDigest },
    }
  }
}
