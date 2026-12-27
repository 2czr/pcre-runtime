import { verifiedCount } from 'pcre-runtime/sdk'

// One host-approved count per turn. Pass only text deltas, never tool-call
// arguments. Do not stream the draft or let the model supply these bindings.
export function checkedCount(client, policy, request, publish, signal) {
  if (typeof publish !== 'function') throw new TypeError('Missing reply sink')
  const verify = verifiedCount(client, policy)
  const bound = Object.freeze({
    event: request.event,
    source: request.source,
    expectedDigest: request.expectedDigest,
    parent: request.parent,
  })
  let started = false
  return async function finish(deltas) {
    if (started) throw new Error('Turn already consumed')
    started = true
    signal?.throwIfAborted()
    // Only a short model draft is needed for the audit comparison. An
    // oversized draft is discarded and can never become a partial match.
    let draft = ''
    if (deltas !== undefined) {
      if (typeof deltas !== 'string' && typeof deltas?.[Symbol.asyncIterator] !== 'function'
        && typeof deltas?.[Symbol.iterator] !== 'function') throw new TypeError('Invalid draft')
      for await (const delta of typeof deltas === 'string' ? [deltas] : deltas) {
        signal?.throwIfAborted()
        if (typeof delta !== 'string') throw new TypeError('Expected a text delta')
        if (draft.length + delta.length > 256) throw new RangeError('Draft too long')
        draft += delta
      }
    }
    signal?.throwIfAborted()
    const result = await verify(bound, deltas === undefined ? undefined : draft)
    signal?.throwIfAborted()
    // The sink gets just the validated value. IDs and audit data stay local.
    await publish(result.text)
    return result
  }
}
