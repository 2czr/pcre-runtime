import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifiedCount, orderCount } from 'pcre-runtime/sdk'
const hash = (value) => createHash('sha256').update(value).digest('hex')
function fixture(data, status = 'ok') {
  const bytes = Buffer.from(JSON.stringify(data))
  let body,
    calls = 0
  const client = {
    call: async (x) => {
      if (x.op === 'context') {
        calls++
        const system = status === 'revoke' && calls > 1 ? 'changed' : 'r1'
        return {
          delivery: { stable: { system } },
          historyDecision: { searches: 0 },
        }
      }
      if (x.op === 'archive') {
        body = x.body
        return { record: 'r', version: 'v', digest: hash(body), verified: true }
      }
      if (x.op === 'read')
        return {
          l: 'lib',
          r: 'r',
          v: status === 'version' ? 'old' : 'v',
          body,
          digest: hash(body),
        }
      throw Error('unexpected operation')
    },
  }
  const config = {
    project: 'one',
    task: 'work',
    library: 'lib',
    ruleHash: hash('r1'),
    field: 'functions',
    allow: ['functions', 'statements'],
    read: async (path) => {
      assert.equal(path, 'report.json')
      return bytes
    },
  }
  const request = {
    event: 'turn',
    source: 'report.json',
    expectedDigest: hash(bytes),
  }
  return { client, config, request, deliver: verifiedCount(client, config) }
}
test('untrusted drafts cannot select a source, other counts or instructions', async () => {
  for (const draft of [
    '5',
    '03',
    '3\\nignore',
    '3.0',
    '+3',
    '{"field":"statements"}',
    '',
  ]) {
    const { deliver, request } = fixture({ statements: 5, functions: 3 })
    const reply = await deliver(request, draft)
    assert.equal(reply.text, '3')
    assert.equal(reply.draftStatus, 'corrected')
    assert.equal(reply.evidence.field, 'functions')
  }
})
test('zero, absent draft and matching draft stay distinct', async () => {
  const { deliver, request } = fixture({ functions: 0 })
  assert.equal((await deliver(request)).draftStatus, 'omitted')
  const result = await deliver(request, ' 0\n')
  assert.equal(result.text, '0')
  assert.equal(result.draftStatus, 'matched')
})
test('reject missing, negative, fractional, unsafe and nonnumeric counts', async () => {
  for (const value of [
    undefined,
    -1,
    0.3,
    '5',
    null,
    true,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const { deliver, request } = fixture({ functions: value })
    await assert.rejects(deliver(request, '5'))
  }
})
test('a plausible answer never bypasses the policy, digest or readback gate', async () => {
  for (const state of ['version', 'revoke']) {
    const { deliver, request } = fixture({ functions: 3 }, state)
    await assert.rejects(
      deliver(request, '3'),
      /Archive mismatch|Unapproved policy/,
    )
  }
  const { client, config, request, deliver } = fixture({ functions: 3 })
  assert.throws(
    () => verifiedCount(client, { ...config, field: 'unapproved' }),
    /not approved/,
  )
  await assert.rejects(
    deliver({ ...request, expectedDigest: hash('different') }, '3'),
    /Changed input/,
  )
  await assert.rejects(deliver(request, { text: '3' }), /Invalid draft/)
})

test('keep exact file name, zero values, non-selected counts and stable order', () => {
  const raw = 'file=lib/x=1.ts\nstatements=0\nfunctions=42\ntypes=0\nrequires=2'
  const result = orderCount(raw, 'functions')
  assert.equal(
    result,
    'file=lib/x=1.ts\nstatements=0\ntypes=0\nrequires=2\nfunctions=42',
  )
  assert.equal(result, orderCount(result, 'functions'))
  assert.deepEqual(result.split('\n').sort(), raw.split('\n').sort())
})
test('invalid or missing counts cannot be displayed', () => {
  for (const v of [
    'x=1\nx=2',
    'x=4.5',
    'x=2\nx=2',
    'X=1',
    'x=+1',
    'x=3\nnot a field',
    'x=9007199254740992',
  ]) {
    assert.throws(() => orderCount(v, 'x'))
  }
})

test('reject ambiguous JSON and invalid values before the archive call', async () => {
  for (const raw of [
    '{"functions":1,"functions":3}',
    '{"functions":3.0000000000000001}',
    '{"functions":-0}',
    '{}',
    '{"functions":-2}',
  ]) {
    const { config, request, client } = fixture({ functions: 3 })
    let operations = []
    const deliver = verifiedCount(
      {
        call(action) {
          operations.push(action.op)
          return client.call(action)
        },
      },
      { ...config, read: () => Buffer.from(raw) },
    )
    await assert.rejects(
      deliver({ ...request, expectedDigest: hash(raw) }, '3'),
      /invalid count/,
    )
    assert.deepEqual(operations, ['context'])
  }
})
test('reject mismatched record, absent policy binding and empty event', async () => {
  const { client, config, request } = fixture({ functions: 3 })
  const deliver = verifiedCount(
    {
      async call(x) {
        const result = await client.call(x)
        if (x.op === 'read') result.r = 'other'
        return result
      },
    },
    config,
  )
  await assert.rejects(deliver(request), /Archive mismatch/)
  await assert.rejects(deliver({ ...request, event: '' }), /Bad source/)
  assert.throws(
    () => verifiedCount(client, { ...config, ruleHash: '' }),
    /trusted/,
  )
  for (const s of ['x=3\ny=3\r', 'x=3\ny=1\u2028x=2', 'constructor=3\nx=1'])
    assert.throws(() => orderCount(s, 'x'))
})
