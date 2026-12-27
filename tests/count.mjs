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

import { checkedCount } from '../examples/checked-count.mjs'

test('a streaming draft stays private until authorization and readback finish', async () => {
  const {client,config,request} = fixture({functions: 4, statements: 55})
  const emitted = []
  const finish = checkedCount(client,config,request,value=>emitted.push(value))
  config.field = 'statements'
  request.source = 'untrusted.json'
  async function *draft() {
    yield '5'
    assert.deepEqual(emitted, [])
    yield '5'
  }
  const answer = finish(draft())
  await assert.rejects(finish('4'), /already consumed/)
  const r = await answer
  assert.equal(r.draftStatus,'corrected')
  assert.deepEqual(emitted,['4'])
  await assert.rejects(finish(), /already consumed/)
})
test('version mismatch, revocation, cancellation and stream errors never publish', async () => {
  for (const kind of ['version','revoke','cancel','broken','large','malformed']) {
    const {client,config,request} = fixture({functions: 4},kind)
    const stop = new AbortController()
    const emitted = []
    async function *draft() {
      yield '4'
      if (kind === 'cancel') stop.abort()
      if (kind === 'broken') throw Error('disconnected')
      if (kind === 'large') yield '0'.repeat(256)
      if (kind === 'malformed') yield {text:'9'}
    }
    const finish = checkedCount(client,config,request,t=>emitted.push(t),stop.signal)
    await assert.rejects(finish(draft()))
    assert.deepEqual(emitted,[])
  }
})
test('a trusted count may be delivered directly and a failed sink is never retried', async () => {
  const {client,config,request} = fixture({functions:0})
  const sent=[]
  const direct=checkedCount(client,config,request,t=>sent.push(t))
  assert.equal((await direct()).draftStatus,'omitted')
  const fail=checkedCount(client,config,request,t=>{sent.push(t);throw Error('write failed')})
  await assert.rejects(fail('9'),/write failed/)
  await assert.rejects(fail('9'),/already consumed/)
  assert.deepEqual(sent,['0','0'])
})

import { countPrompt, countQuestion, answerCount } from '../examples/count-prompt.mjs'

test('the complete host request survives and only the approved label is prefixed', () => {
  const query = countQuestion('Count functions', 'functions=4\nstatements=8', 'functions')
  assert.equal(query, 'Count functions\nCURRENT\nstatements=8\nfunctions=4')
  const before = {role:'assistant',content:'4'}
  const user = {role:'user',content:query}
  for (const payload of [
    {instructions:'rule',tools:[],input:[before,{role:'user',content:[{text:query}]}],client_metadata:{id:'test'}},
    {messages:[{role:'system',content:'rule'},before,user],tools:[]},
  ]) {
    const calls = []
    const model = {tokenize:(s, control = false) => {calls.push({s,control});return [1]}}
    const saved = structuredClone(payload)
    const ids = countPrompt(model, payload, query, 'functions')
    assert.equal(ids.length,8)
    assert.deepEqual(payload,saved)
    assert.deepEqual(JSON.parse(calls[3].s),saved)
    assert.equal(calls[5].s,query)
    assert.equal(calls.at(-1).s,'functions=')
    assert.deepEqual(calls.map(c=>c.control),[true,false,true,false,true,false,true,false])
    assert.throws(()=>countPrompt(model,payload,query,'functions',72),/window/)
    assert.throws(()=>countPrompt(model,payload,query+'x','functions'),/mismatch/)
    assert.throws(()=>countPrompt(model,{...payload,missing:undefined},query,'functions'),/Lossy/)
  }
})
test('a local completion cannot replace the verified count or choose a different field', async () => {
  const {client,config,request} = fixture({functions:3,statements:8})
  const sent=[]
  const query=countQuestion('Count functions','functions=3\nstatements=8','functions')
  const data={client,policy:config,request,query,publish:t=>sent.push(t),
    payload:{messages:[{role:'user',content:query}]},model:{tokenize:()=>[1]},
    completion:{generateCompletion:async(ids,options)=>{
      assert.equal(options.disableContextShift,true)
      assert.deepEqual(sent,[])
      return '8'
    }}}
  const result=await answerCount(data)
  assert.equal(result.draftStatus,'corrected')
  assert.deepEqual(sent,['3'])
  await assert.rejects(answerCount({...data,policy:{...config,field:'untrusted'}}),/not approved/)
  assert.deepEqual(sent,['3'])
})

test('a stale or ambiguous user turn cannot be selected from the request', () => {
 const model={tokenize:()=>[1]}, field='functions'
 const first={role:'user',content:'approved'}
 const extra={role:'user',content:'different'}
 const done={role:'assistant',content:'5'}
 for(const messages of [[first,extra],[first,first],[first,done,extra]])
  assert.throws(()=>countPrompt(model,{messages},'approved',field),/mismatch/)
 assert.equal(countPrompt(model,{messages:[first,{role:'user',content:'Current runtime context. platform'}]},'approved',field).length,8)
})
