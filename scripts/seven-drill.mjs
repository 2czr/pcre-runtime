// Isolated black-box acceptance. No edits to existing services or caller policies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtemp, copyFile, writeFile, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from 'pcre-runtime/sdk'
import { projectRequest, projectResponses } from 'pcre-runtime/dsh'

const hash = s => createHash('sha256').update(s).digest('hex')
const project = 'seven-' + randomBytes(10).toString('hex')
const dir = await mkdtemp(join(tmpdir(),'pcre-seven-'))
let policyDigest=''
const docker = (...args) => execFileSync('docker',args,{cwd:dir,encoding:'utf8',timeout:240000,
  env:{...process.env,PCRE_HOST_PORT:'0',PCRE_POLICY_SHA256:policyDigest},windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
const compose = (...args) => docker('compose','-p',project,'-f','compose.yaml',...args)
const volumes = () => docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project)
for(const file of ['compose.yaml','compose.policy.yaml'])
  await copyFile(new URL('../'+file,import.meta.url),join(dir,file))
assert.equal(compose('ps','-aq'),'')
assert.equal(volumes(),'')
const version = JSON.parse(await readFile(new URL('../package.json',import.meta.url))).version
const expected = docker('image','inspect','--format','{{.Id}}','pcre-runtime:'+version)
const report = {version,project,image:expected,started:new Date(),driver:hash(await readFile(new URL(import.meta.url))),actors:[]}
const roles = ['rules','current','history','tools','index','workspace','governance']
const instructions = '上线必须签字，未确认前只能查看。'
const examples = [
  {request:'查询承运单的状态',response:'请先提供单号。'},
  {request:'测试系统的连接超时是多少？',response:'请核对已批准的超时设置。'}
]
const adapter = process.argv.includes('--approved-examples')
  ? await import('../examples/approved-examples.mjs') : null
const rule = adapter ? adapter.exampleRule(instructions,examples) : instructions
if(adapter)report.hostExample=hash(await readFile(new URL('../examples/approved-examples.mjs',import.meta.url)))
const tool = {name:'review.lookup',description:'只读查看交接状态',parameters:{type:'object',properties:{}}}
const question = '青柏网关的连接超时是多少？'
const fact = '青柏网关的连接超时为750毫秒。'
const historyFact = '槐山联运站派单编号为QZ814。'
const prompt = ['谢谢大家，辛苦了！祝大家工作顺利！'.repeat(6),'版本 2.5，未经批准不得发布。',question]
const policyRows = []
const session = 'release-review'
const task = hash(session)
let origin, control
const identity = name => compose('exec','-T','api','node','docker/identity.mjs',name)
const client = name => new Client(origin,JSON.parse(identity(name)).PCRE_KEY)
async function admin(body) {
  const res=await fetch(origin+'/v2/control',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{authorization:'Bearer '+control,'content-type':'application/json'},body:JSON.stringify(body)})
  assert.equal(res.status,200,'control '+body.op+' '+res.status)
  return res.json()
}
async function up(bound) {
  if(bound){
    const policy=JSON.stringify(policyRows)
    policyDigest=hash(policy)
    await writeFile(join(dir,'policies.json'),policy)
  }
  compose(...(bound?['-f','compose.policy.yaml']:[]),'up','-d','--no-build','--wait','--wait-timeout','180')
  const endpoint=compose('port','api','43872')
  assert.match(endpoint,/^127\.0\.0\.1:\d+$/)
  assert.equal(docker('inspect','--format','{{.Image}}',compose('ps','-q','api')),expected)
  origin='http://'+endpoint
  control=identity('control')
}

async function provision(harness) {
  const login='v2_'+harness, actor=client(harness)
  const inventory=await admin({op:'inventory',harness})
  assert.deepEqual(inventory.partitions.map(p=>p.name).sort(),[...roles].sort())
  const libs={}
  async function create(partition, topic=partition) {
    const {l}=await admin({op:'create',harness,project,topic,partition})
    await admin({op:'grant',library:l,login,role:'editor',actions:['read','write','retrieve','inject','compress','cross_reference']})
    return l
  }
  for(const name of roles)libs[name]=await create(name)
  let seq=0
  async function put(library,body) {
    const {record}=await actor.call({op:'save',library,source:'fixture',event:'seed'+seq++,body})
    return {record,digest:hash(body)}
  }
  const pin=await put(libs.rules,rule)
  const contract=await put(libs.tools,JSON.stringify(tool))
  const stored=await put(libs.index,fact)
  const past=await put(libs.history,historyFact)
  for(const l of [libs.current,libs.workspace,libs.governance,await create('index','unbound')])
    await put(l,'青柏网关的连接超时为888毫秒。')
  await admin({op:'historyPolicy',harness,expected:0,settings:{hot:1,high:35}})
  policyRows.push({login,policies:[{project,requireRules:true,rules:[pin],
    tools:[{...contract,name:tool.name}],knowledgeLibraries:[libs.index]}]})
  return {login,harness,libs,stored,past,pin}
}
async function verify({login,harness,libs,stored,past,pin}) {
  const actor=client(harness), call=x=>actor.call(x)
  const input={op:'context',project,task,current:question,query:question,delivery:{tools:[tool]},window:8192,reserve:512}
  const context=(extra={})=>call({...input,...extra})
  await assert.rejects(context({delivery:undefined}),{status:400})
  const first=await context()
  assert.equal(first.delivery.stable.system,rule)
  assert.deepEqual(first.delivery.stable.tools,[tool])
  const refs=first.delivery.dynamic.references
  assert.equal(refs.length,1)
  assert.equal(refs[0].record,stored.record)
  assert.equal(refs[0].text,fact)
  assert.ok(refs[0].version&&refs[0].source)
  assert.ok(first.usage.used<=first.usage.available)
  assert.equal(first.delivery.dynamic.current,question)
  assert.equal((await context({evidenceBudget:0})).delivery.dynamic.references.length,0)
  const existing=await context({supplied:[fact]})
  assert.equal(existing.historyDecision.searches,0)
  assert.equal(existing.delivery.dynamic.references.length,0)
  const pastQuestion='槐山联运站的派单编号是什么？'
  const history=await context({query:pastQuestion,current:pastQuestion})
  assert.equal(history.delivery.dynamic.references[0].record,past.record)
  assert.equal((await call({op:'read',record:past.record})).body,historyFact)
  const other=client(harness==='dsh'?'codex':'dsh')
  await assert.rejects(other.call({op:'read',record:past.record}),{status:404})
  const changed={...tool,description:'changed'}
  assert.deepEqual((await context({delivery:{tools:[changed]}})).delivery.stable.tools,[])
  const ns={name:'review',type:'namespace',tools:[{...tool,name:'lookup',type:'function'}]}
  const body=harness==='codex'?
    {instructions:'host',input:prompt.map(text=>({role:'user',content:[{type:'input_text',text}]})),tools:[ns]}:
    {provider:'pcre-deepseek',model:'local',sessionId:session,system:'host',tools:[tool],
      messages:prompt.map(text=>({role:'user',source:{kind:'user'},content:[{type:'text',text}]}))}
  const projectTurn=request=>harness==='codex'?
    projectResponses(request,actor,{thread:session,project,library:libs.history,window:8192,reserve:512,
      turns:prompt.map(hash),managedNamespaces:[ns]}):
    projectRequest(request,actor,{window:8192,reserve:512,tools:[tool.name],archiveLibrary:libs.history},project)
  const dispatch=adapter?adapter.withExamples({harness,project:projectTurn,hostInstructions:'host',
    instructions,examples,window:8192,reserve:512,measure:m=>Buffer.byteLength(JSON.stringify(m))+96}):projectTurn
  const outgoing=await dispatch(body)
  const all=outgoing.input??outgoing.messages
  if(adapter){
    assert.equal(all.length,5)
    assert.deepEqual(all.slice(0,2).map(m=>m.content[0].text),[examples[1].request,examples[1].response])
    assert.equal((body.input??body.messages).length,3)
  }
  const messages=all.slice(adapter?2:0)
  assert.ok((outgoing.instructions??outgoing.system).includes(rule))
  assert.deepEqual(outgoing.tools,harness==='codex'?[ns]:[tool])
  assert.equal(messages[1].content[0].text,prompt[1])
  assert.equal(messages[2].content[0].text,question)
  const projected=JSON.parse(messages[2].content[1].text.split('PCRE evidence only. ')[1])
  assert.deepEqual(projected,refs)
  assert.ok(!JSON.stringify(outgoing).includes('888毫秒'))
  const restored=await call({op:'restoreWindow',project,library:libs.history,task,budget:20000})
  assert.deepEqual(restored.rows.map(r=>r.body),prompt.slice(0,2))
  const index=(await admin({op:'inventory',harness})).partitions.find(p=>p.name==='index')
  const next=await admin({op:'partition',harness,name:index.name,expected:index.revision,enabled:true,
    cap:1,floor:0,threshold:index.threshold,priority:index.priority})
  assert.equal((await context()).delivery.dynamic.references.length,0)
  await admin({op:'rollback',harness,name:index.name,expected:next.revision,revision:index.revision})
  assert.deepEqual((await context()).delivery.dynamic.references,refs)
  const ended=await call({op:'endTask',project,library:libs.history,task,generation:restored.generation})
  assert.ok(ended.ended&&ended.originalsRetained)
  await admin({op:'revoke',login,library:libs.index})
  await assert.rejects(call({op:'read',record:stored.record}),{status:404})
  assert.equal((await context()).delivery.dynamic.references.length,0)
  await admin({op:'revoke',login,library:libs.tools})
  assert.deepEqual((await context()).delivery.stable.tools,[])
  await admin({op:'revoke',login,library:libs.rules})
  await assert.rejects(context(),{status:422})
  if(adapter)await assert.rejects(dispatch(body),{status:422})
  const trace=await admin({op:'trace',harness,project,task,login})
  assert.ok(trace.rows.some(x=>x.stage==='context'&&x.records.some(r=>r.record===stored.record)))
  assert.ok(trace.rows.some(x=>x.stage==='endTask'))
  report.actors.push({harness,roles,refs,archiveRows:restored.rows.length,wire:hash(JSON.stringify(outgoing)),
    used:first.usage.used,available:first.usage.available,trace:trace.rows.length,duplicateSearches:existing.historyDecision.searches,
    rollback:true,ended:true,revoked:true})
}

try {
  await up(false)
  const profiles=[]
  for(const h of ['dsh','codex'])profiles.push(await provision(h))
  await up(true)
  for(const profile of profiles)await verify(profile)
} finally {
  try {
    compose('down','-v','--timeout','30')
    assert.equal(compose('ps','-aq'),'')
    assert.equal(volumes(),'')
  } finally {
    await rm(dir,{recursive:true,force:true})
  }
}
console.log(JSON.stringify({...report,cleaned:true,finished:new Date()}))
