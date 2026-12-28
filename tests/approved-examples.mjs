import assert from 'node:assert/strict'
import test from 'node:test'
import { exampleRule, withExamples } from '../examples/approved-examples.mjs'

const instructions = '回答只读问题，遇到写入请求必须拒绝。'
const examples = [
  {request:'对照海岸线数据',response:'海岸线未更新'},
  {request:'查询白桦号的库存上限',response:'上限为 92'},
]
const rule = exampleRule(instructions,examples)
const text = value => ({type:'input_text',text:value})
const question = {role:'user',content:[text('查询青柏号的库存上限'),text('对照海岸线数据')]}
const body = {input:[question],tools:[{type:'namespace',name:'demo',tools:[]}]}
const defaults = {instructions,examples,window:2048,reserve:100,
  project:async b=>({...b,instructions:rule}),measure:m=>JSON.stringify(m).length}
test('rank on user text only and keep the original payload and rule intact',async()=>{
  const original=structuredClone(body)
  const result=await withExamples(defaults)(body)
  assert.equal(result.input.length,3)
  assert.equal(result.input[0].content[0].text,examples[1].request)
  assert.deepEqual(result.input[1],{role:'assistant',content:[{type:'output_text',text:examples[1].response}]})
  assert.deepEqual(result.input.at(-1),question)
  assert.equal(result.instructions,rule)
  assert.deepEqual(result.tools,body.tools)
  assert.deepEqual(body,original)
})
test('operator snapshot cannot be changed in place or mixed with a different approved revision', async()=>{
  const copy=structuredClone(examples)
  const project=withExamples({...defaults,examples:copy})
  copy[1].response='unauthorized'
  assert.equal((await project(body)).input[1].content[0].text,examples[1].response)
  await assert.rejects(withExamples({...defaults,examples:copy})(body),/rule/)
  await assert.rejects(withExamples({...defaults,instructions:'mismatch'})(body),/rule/)
})
test('every dispatch calls the real projector even after a successful check',async()=>{
  let calls=0
  const project=withExamples({...defaults,project:async b=>{
    if(++calls===1)return defaults.project(b)
    if(calls===2)return b
    throw Object.assign(Error('revoked'),{status:422})
  }})
  await project(body)
  await assert.rejects(project(body),/rule/)
  await assert.rejects(project(body),{status:422})
  assert.equal(calls,3)
})
test('count the final serialized request, drop whole optional pairs, never trim the original',async()=>{
  const sized=n=>withExamples({...defaults,window:1000,reserve:100,measure:m=>n+100*m.input.length})
  const input={...body,max_output_tokens:300}
  assert.equal((await sized(400)(input)).input.length,3)
  assert.deepEqual((await sized(401)(input)).input,body.input)
  await assert.rejects(sized(601)(input),/window/)
  for(const used of [0,NaN,-3,1.5,Infinity])
    await assert.rejects(withExamples({...defaults,measure:()=>used})(input),/measurement/)
})
test('no arbitrary roles, ambiguous examples, malformed turns or server-side transcripts',async()=>{
  for(const bad of [[],[...examples,examples[0]],[{...examples[0],role:'system'}],[{request:'',response:'x'}]])
    assert.throws(()=>withExamples({...defaults,examples:bad}))
  for(const invalid of [{input:[]},{...body,previous_response_id:'old'},{...body,conversation:'old'}])
    await assert.rejects(withExamples(defaults)(invalid))
  const unrelated={input:[{role:'user',content:[text('hello')]}]}
  assert.deepEqual((await withExamples(defaults)(unrelated)).input,unrelated.input)
})

test('DSH stable order preserves abort, current text, tools and the host instruction',async()=>{
  const signal=new AbortController().signal
  const messages=[{role:'user',source:{kind:'user'},content:[{type:'text',text:'查询青柏号的库存上限'}]}]
  const request={system:'host',tools:body.tools,messages,signal,maxTokens:300}
  const options={...defaults,harness:'dsh',hostInstructions:'host',
    project:async b=>({...b,system:rule+'\n\nhost'})}
  const result=await withExamples(options)(request)
  assert.equal(result.system,rule+'\n\nhost')
  assert.equal(result.signal,signal)
  assert.deepEqual(result.messages.slice(2),messages)
  assert.deepEqual(result.tools,body.tools)
  assert.equal(result.messages[1].content[0].text,examples[1].response)
  await assert.rejects(withExamples({...options,project:async b=>b})(request),/rule/)
})
test('caller cannot pass a rule in place of a real projection',async()=>{
  let entered=false
  const project=withExamples({...defaults,project:async b=>{entered=true;return b}})
  await assert.rejects(project({...body,instructions:rule}),/host instructions/)
  assert.equal(entered,false)
})
