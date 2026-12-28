import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { compactedHistory } from '../examples/compacted-history.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const user = text => ({role:'user',content:[{type:'input_text',text}]})
const envelope = (...texts) => ({input:texts.map(user)})

function fixture(window = 32768) {
  const rows = new Map()
  const binding = {thread:'session',project:'local',library:'history',window,reserve:512}
  const client = {call:async x => {
    assert.equal(x.task,digest(binding.thread))
    assert.equal(x.project,binding.project)
    if (x.op==='archive') {
      assert.equal(x.library,binding.library)
      const r = 'record-'+rows.size, v = 'version-'+rows.size
      const row = {r,v,l:x.library,body:x.body,digest:digest(x.body),origin:'pcre-archive/user/'+x.task}
      rows.set(r,row)
      return {verified:true,record:r,version:v,digest:row.digest}
    }
    assert.equal(x.op,'read')
    return rows.get(x.record)
  }}
  const projected = []
  const history = compactedHistory(client,binding,async (body,actor,{turns})=>{
    assert.equal(actor,client)
    projected.push(turns)
    return body
  })
  let serial=0, current
  const begin = (text, options, id='turn-'+(++serial)) => {
    current=id
    history.begin(text,options)
    history.notice({method:'turn/started',params:{threadId:'session',turn:{id}}})
  }
  const post = async (...texts) => {
    begin(texts.at(-1))
    return history.projectRequest(envelope(...texts))
  }
  function notice(action,id='id',threadId='session',turnId=current) {
    history.notice({method:'item/'+action,params:{threadId,turnId,item:{type:'contextCompaction',id}}})
  }
  function compact(id) { notice('started',id); notice('completed',id) }
  return {client,begin,history,post,notice,compact,rows,projected}
}

test('keep the exact suffix and verify evicted originals without reinjection', async()=>{
  const h=fixture()
  await h.post('first')
  await h.post('first','second')
  h.begin('third')
  h.compact()
  const before=envelope('second','summary by host','third')
  const result=await h.history.projectRequest(before)
  assert.deepEqual(result,{result:before,dropped:1,offset:1,shortened:[]})
  assert.deepEqual(h.projected[2],['second','third'].map(digest))
  assert.equal(await h.history.readTurn(0),'first')
  await h.post('second','third','fourth')
  h.history.close()
  await assert.rejects(h.history.readTurn(0),/inactive/)
})

for (const [name,signal,remaining] of [
  ['no notice',()=>{},['b']],
  ['wrong thread',h=>{h.notice('started','id','other');h.notice('completed','id','other')},['b']],
  ['stale matched pair',h=>{h.notice('started','id','session','other');h.notice('completed','id','session','other')},['b']],
  ['incomplete event',h=>h.notice('started'),['b']],
  ['changed event ID',h=>{h.notice('started');h.notice('completed','other')},['b']],
  ['changed turn ID',h=>{h.notice('started');h.notice('completed','id','session','other')},['b']],
  ['interior deletion',h=>h.compact(),['a']],
  ['reordering',h=>h.compact(),['b','a']],
  ['duplicate',h=>h.compact(),['b','b']],
  ['corrupted original',h=>{h.compact();h.rows.get('record-0').body='changed'},['b']],
  ['cross-library original',h=>{h.compact();h.rows.get('record-0').l='other'},['b']],
]) test('reject '+name+' before projection',async()=>{
  const h=fixture()
  await h.post('a')
  await h.post('a','b')
  h.begin('c')
  signal(h)
  await assert.rejects(h.history.projectRequest(envelope(...remaining,'c')),/PCRE/)
  assert.equal(h.projected.length,2)
})

test('do not reuse a completed compaction notice',async()=>{
  const h=fixture()
  await h.post('a')
  h.begin('b')
  h.compact()
  await h.history.projectRequest(envelope('b'))
  h.begin('c')
  h.compact()
  await assert.rejects(h.history.projectRequest(envelope('c')),/inactive/)
})

test('on overflow only an approved old excerpt may shrink, without mutating the envelope',async()=>{
  const h=fixture(840)
  const instruction='Find the edge cases.\n', excerpt='one two three four five '.repeat(50)
  const original=instruction+excerpt, current='Now check the new code. '.repeat(10)
  h.begin(original,{excerptStart:instruction.length})
  await h.history.projectRequest(envelope(original))
  h.begin(current)
  h.compact()
  const body=envelope(original,current)
  const before=structuredClone(body)
  const result=await h.history.projectRequest(body)
  assert.deepEqual(body,before)
  assert.deepEqual(result.shortened,[0])
  assert.equal(result.result.input[0].content[0].text,instruction+'[PCRE archived source #1 '+digest(original)+']')
  assert.deepEqual(result.result.input[1],body.input[1])
  assert.equal(await h.history.readTurn(0),original)
  assert.deepEqual(h.projected[1],[digest(current)])
})

test('never shorten an unapproved original or current task to fit',async()=>{
  const h=fixture(840)
  const old='Review this.\n'+'one two three four five '.repeat(50)
  await h.post(old)
  const current='Keep the task.\n'+'one two three four five '.repeat(20)
  h.begin(current,{excerptStart:15})
  h.compact()
  await assert.rejects(h.history.projectRequest(envelope(old,current)),/insufficient approved/)
  assert.equal(h.projected.length,1)
})

test('reject a boundary inside an instruction',()=>{
  const h=fixture()
  assert.throws(()=>h.begin('Keep this intact.\ncode',{excerptStart:6}),/boundary/)
})

test('a repeated question is a new turn with its own retrievable record',async()=>{
  const h=fixture()
  await h.post('again')
  await h.post('again','again')
  h.begin('again')
  h.compact()
  const outcome=await h.history.projectRequest(envelope('again','again'))
  assert.equal(outcome.dropped,1)
  assert.equal(h.rows.size,3)
  for(let i=0;i<3;i++)assert.equal(await h.history.readTurn(i),'again')
})

test('a replayed turn start cannot authorize a new compaction',async()=>{
  const h=fixture()
  await h.post('a')
  h.begin('b',undefined,'turn-1')
  h.compact('fresh-item')
  await assert.rejects(h.history.projectRequest(envelope('b')),/inactive/)
  assert.equal(h.rows.size,1)
})

test('reject an invalid compaction item ID before archiving',async()=>{
  const h=fixture()
  await h.post('a')
  h.begin('b')
  h.compact({id:'not a string'})
  await assert.rejects(h.history.projectRequest(envelope('b')),/inactive/)
  assert.equal(h.rows.size,1)
})

test('unknown user text after the current turn must fail before archiving',async()=>{
  const h=fixture()
  h.begin('question')
  await assert.rejects(h.history.projectRequest(envelope('question','unexpected')),/current turn/)
  assert.equal(h.rows.size,0)
  assert.equal(h.projected.length,0)
})

test('a late invalid notice during an archive must stop projection',async()=>{
  const h=fixture()
  const call=h.client.call
  h.client.call=async x=>{
    const reply=await call(x)
    h.notice('started','late')
    return reply
  }
  await assert.rejects(h.post('a'),/inactive/)
  assert.equal(h.projected.length,0)
})
