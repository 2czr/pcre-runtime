// Isolated black-box acceptance. No edits to existing services or caller policies.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { mkdtemp, copyFile, writeFile, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from 'pcre-runtime/sdk'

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
const rule = instructions
const tool = {name:'review.lookup',description:'只读查看交接状态',parameters:{type:'object',properties:{}}}
const question = '青柏网关的连接超时是多少？'
const fact = '青柏网关的连接超时为750毫秒。'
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
  const aux=await create('index','mirror')
  const third=await create('index','runbook')
  const spare=await create('index','unapproved')
  const rec={}
  const write=async(id,library,source,body,parent)=>{
    const {record}=await actor.call({op:'save',library,source,event:id,body,parent})
    rec[id]={record,body,source,library}
  }
  await write('primary',libs.index,'settings/primary.txt',fact)
  await write('copy',aux,'settings/copy.txt',fact)
  await write('equivalent',third,'settings/runbook.txt','青柏网关的连接超时为0.75秒。')
  await write('extra',aux,'settings/retry.txt','青柏网关的重试次数为3次。')
  await write('near',third,'settings/secondary.txt','青柏网关分站的连接超时为5秒。')
  await write('forbidden',spare,'settings/other.txt','青柏网关的连接超时为9秒。')
  const bound=[libs.index,aux,third]
  policyRows.push({login,policies:[{project,requireRules:true,rules:[pin],
    tools:[{...contract,name:tool.name}],knowledgeLibraries:bound}]})
  return {login,harness,libs,third,aux,rec}
}

async function verify({login,harness,libs,third,aux,rec}) {
 const actor=client(harness),call=data=>actor.call(data)
 const out={harness,steps:[]}
 report.actors.push(out)
 const ask=async(label,query=question,options={})=>{
  const x=await call({op:'context',project,task,current:query,query,delivery:{tools:[tool]},window:8192,reserve:512,...options})
  assert.equal(x.delivery.stable.system,rule)
  assert.deepEqual(x.delivery.stable.tools,[tool])
  const refs=x.delivery.dynamic.references
  const ids=[]
  for(const ref of refs){
    const id=Object.keys(rec).find(k=>rec[k].record===ref.record)
    assert.ok(id&&!['near','forbidden'].includes(id))
    assert.equal(ref.text,rec[id].body)
    assert.ok(ref.source&&ref.version)
    assert.equal((await call({op:'read',record:ref.record})).body,ref.text)
    ids.push(id)
  }
  assert.equal(new Set(refs.map(r=>r.text)).size,refs.length)
  const step={label,ids,refs,kind:x.admission?.kind,gaps:x.gaps,conflicts:x.conflicts,searches:x.historyDecision.searches}
  out.steps.push(step)
  console.log(harness,label,ids,step.kind,x.gaps,x.conflicts?.length)
  return step
 }
 const both='青柏网关的连接超时和重试次数分别是多少？'
 const qualified='青柏网关的连接超时是多少？请保留限制。'
 await ask('same')
 await ask('complement',both)
 await ask('missing','青柏网关的连接超时和连接上限分别是多少？')
 await ask('supplied',question,{supplied:[fact]})
 const upd=async(id,old,body)=>{
  const {library,source,record:parent}=rec[old]
  const {record}=await call({op:'save',library,source,event:id,body,parent})
  rec[id]={record,library,body,source}
 }
 await upd('condition1','equivalent','青柏网关的连接超时为0.75秒。仅限内网使用。')
 await ask('constraint',qualified)
 await upd('condition2','copy',fact+'禁止高峰切换。')
 await ask('constraints',qualified)
 await ask('plainAfter',question)
 await ask('low',qualified,{evidenceBudget:1})
 await upd('other','condition2','青柏网关的连接超时为900毫秒。')
 await ask('conflict')
 await upd('updated','other',fact)
 await ask('resolved')
 await admin({op:'revoke',library:third,login})
 await assert.rejects(call({op:'read',record:rec.condition1.record}),{status:404})
 await ask('revoked',qualified)
 await ask('remaining')
 await admin({op:'revoke',library:aux,login})
 await ask('partial',both)
 await admin({op:'revoke',library:libs.index,login})
 await ask('empty')
 const steps=Object.fromEntries(out.steps.map(s=>[s.label,s]))
 for(const label of ['same','remaining','resolved'])assert.equal(steps[label].ids.length,1)
 assert.equal(steps.complement.ids.length,2)
 assert.ok(steps.complement.ids.includes('extra'))
 assert.deepEqual(steps.missing.gaps,['青柏网关的连接上限'])
 assert.equal(steps.supplied.searches,0)
 assert.deepEqual(steps.supplied.ids,[])
 assert.deepEqual(steps.constraint.ids,['condition1'])
 for(const label of ['constraints','plainAfter']){
  assert.deepEqual(steps[label].ids.slice().sort(),['condition1','condition2'])
  assert.equal(steps[label].kind,'attributes')
 }
 for(const [label,kind] of Object.entries({low:'budget',conflict:'conflict',revoked:'incomplete',empty:'insufficient'})){
  assert.deepEqual(steps[label].ids,[])
  assert.equal(steps[label].kind,kind)
 }
 assert.equal(steps.conflict.conflicts.length,1)
 assert.deepEqual(steps.resolved.ids,['condition1'])
 assert.deepEqual(steps.partial.ids,['primary'])
 assert.deepEqual(steps.partial.gaps,['青柏网关的重试次数'])
 out.verified=true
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
