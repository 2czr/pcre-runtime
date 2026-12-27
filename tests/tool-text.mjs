import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { checkedToolText } from '../examples/checked-tool-text.mjs'

const hash = b => createHash('sha256').update(b).digest('hex')
function fixture({ raw = '{"file":"../lib/index.cjs","other":"private"}', change, interrupt, source } = {}) {
  let body, checks = 0, reads = 0
  const sent = [], events = []
  const abort = new AbortController()
  const policy = {
    project: 'alpha', task: 'run1', library: 'lib', ruleHash: hash('v1'),
    field: 'file', allow: ['file'], read: async name => {
      assert.equal(name, 'tool')
      return Buffer.from(++reads === 2 && source ? source : raw)
    },
  }
  const request = { event: 'module1', expectedDigest: hash(raw), source: 'tool' }
  const client = { call: async x => {
    events.push(x.op)
    assert.equal(x.project, 'alpha')
    assert.equal(x.task, 'run1')
    if (x.op === 'context') {
      const system = ++checks === 2 && change ? 'v2' : 'v1'
      assert.equal(x.delivery.history, 'none')
      return { delivery: { stable: { system } }, historyDecision: { searches: 0 } }
    }
    if (x.op === 'archive') {
      assert.equal(x.role, 'tool')
      assert.equal(x.library, 'lib')
      body = x.body
      assert.ok(!body.includes('private'))
      return { verified: true, digest: hash(body), record: 'r', version: 'v', source: 's' }
    }
    assert.equal(x.op, 'read')
    if (interrupt === 'abort') abort.abort()
    if (interrupt === 'revoke') throw Error('revoked')
    return { l: 'lib', r: 'r', v: 'v', s: 's', body, digest: hash(body),
      ...(interrupt ? { [interrupt]: 'wrong' } : {}) }
  } }
  return { policy, request, sent, events, create: () =>
    checkedToolText(client, policy, request, text => sent.push(text), abort.signal) }
}

test('the host binds one approved value, never the draft or another field', async () => {
  for (const [draft, status] of [[undefined,'omitted'],['../lib/index.cjs','matched'],['../lib','corrected']]) {
    const f = fixture(), finish = f.create()
    f.policy.field = 'other'
    f.request.source = 'different'
    const result = await finish(draft)
    assert.equal(result.draftStatus, status)
    assert.deepEqual(f.sent, ['../lib/index.cjs'])
    assert.deepEqual(f.events, ['context','archive','read','context'])
    await assert.rejects(finish(draft), /consumed/)
  }
})
test('changed source, policy, receipt, cancellation and access loss prevent publication', async () => {
  for (const options of [{ source: '{"file":"changed"}' }, { change: true },
    ...['abort','revoke','l','r','v','s','body','digest'].map(interrupt => ({ interrupt }))]) {
    const f = fixture(options)
    await assert.rejects(f.create()('plausible'))
    assert.deepEqual(f.sent, [])
  }
})
test('ambiguous, missing, oversized and multiline tool fields fail before archive', async () => {
  for (const raw of ['{"file":"a","file":"b"}', '{}', '[]', '{"file":42}', '{"file":null}',
    ...['', ' ', 'a\nb', '\u202e', 'x'.repeat(1025)].map(file => JSON.stringify({file}))]) {
    const f = fixture({ raw })
    await assert.rejects(f.create()())
    assert.deepEqual(f.events, ['context'])
    assert.deepEqual(f.sent, [])
  }
})
test('unapproved selectors and competing sends fail closed', async () => {
  const f = fixture()
  f.policy.allow = []
  assert.throws(f.create, /binding/)
  const g = fixture(), finish = g.create()
  const attempts = await Promise.allSettled([finish('a'),finish('b')])
  assert.deepEqual(attempts.map(a => a.status), ['fulfilled','rejected'])
  assert.equal(g.sent.length, 1)
})
