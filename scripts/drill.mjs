// Disposable synthetic-only migration check. Run on separate clean runners.
// The CLI archive has no passwords or grants. Do not export live project data.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync as read,writeFileSync as write} from 'node:fs'
import {execFileSync} from 'node:child_process'
const mode=process.argv[2]
const project=process.env.COMPOSE_PROJECT_NAME
assert.match(project,/^pcre-drill-[0-9]+-(origin|target)$/)
assert.ok(['origin','target'].includes(mode)&&project.endsWith('-'+mode))
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const machine=process.env.RUNNER_FINGERPRINT
assert.match(machine,/^[a-f0-9]{64}$/)
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',maxBuffer:8e6,timeout:240000,windowsHide:true}).trim()
const compose=(...args)=>docker(['compose',...args])
assert.equal(compose('ps','-aq'),'','Use a fresh Compose project')
assert.equal(docker(['volume','ls','-q','--filter','label=com.docker.compose.project='+project]),'','Use empty volumes')
const up=(...args)=>compose('up','-d','--no-build','--wait','--wait-timeout','160',...args)
const show=(...parts)=>console.log(mode,...parts)
const run=(service,code,data=null)=>{
 const args=service==='api'?['exec','-T','api']:['run','--rm','--no-deps','-T','init']
 const script="import assert from 'node:assert/strict';\nconst input="+JSON.stringify(data)+";\n"+code
 return JSON.parse(docker(['compose',...args,'node','--input-type=module','-'],script))
}
const helpers=String.raw`
import {config} from './modules/http/dist/runtime.js'
import {Client} from './modules/sdk/dist/index.js'
const cfg=await config(), [a,b]=cfg.users
const address='http://127.0.0.1:'+cfg.port
const user=new Client(address,a.key),other=new Client(address,b.key)
const call=x=>user.call(x)
const admin=async x=>{
 const r=await fetch(address+'/v2/control',{method:'POST',headers:{authorization:'Bearer '+cfg.control.key,'content-type':'application/json'},body:JSON.stringify(x)})
 assert.ok(r.ok)
 return r.json()
}
const facts=Array.from({length:24},(_,i)=>'蓝杉仓库第'+i+'批 单据号 '+input.seed+'-'+i+'。')
const tool='库存清单📦\n'.repeat(6400)
const job={project:'local',task:'recovery',role:'tool'}
const print=v=>console.log(JSON.stringify(v))
`
const owner=String.raw`
import {readFileSync,writeFileSync,chownSync,chmodSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
const password=readFileSync('/owner/password','utf8')
chownSync('/state',1000,1000)
chmodSync('/state',0o700)
process.setgroups([])
process.setgid(1000)
process.setuid(1000)
const invoke=op=>JSON.parse(execFileSync(process.execPath,['modules/cli/dist/index.js',op,'/state/archive.json'],{env:{...process.env,PGPASSWORD:password},encoding:'utf8'}))
`
const file='handoff.json'
if(mode==='origin'){
 up()
 const seed=randomUUID()
 const ids=run('api',helpers+`
 const original=[]
 const library=a.library
 for(const [i,body] of facts.entries()){
   const saved=await call({op:'save',source:'fixture',library,body,event:'event'+i})
   const {r,v,s,digest}=await call({op:'read',record:saved.record})
   original.push({r,v,s,digest})
 }
 const update=await call({op:'save',source:'fixture',library,event:'rev',body:facts[0]+'更正',parent:original[0].r})
 const archived=await call({op:'archive',library,body:tool,event:'tool',...job})
 assert.equal((await call({op:'read',record:archived.record,task:job.task})).body,tool)
 print({library,original,update:update.record,archive:archived.record})
`,{seed})
 const archive=run('init',owner+`
 assert.equal(invoke('backup').backup,true)
 const bytes=readFileSync('/state/archive.json','utf8')
 const cfg=JSON.parse(readFileSync('/state/pcre.local'))
 for(const secret of [password,...[...cfg.users,cfg.control].flatMap(u=>[u.key,u.password])])assert.ok(!bytes.includes(secret))
 console.log(bytes)
`)
 const state=JSON.parse(archive.payload)
 assert.equal(state.data.original.length,26)
 assert.ok(!state.data.principal&&!state.data.access_rule)
 assert.equal(digest(archive.payload),archive.checksum)
 write(file,JSON.stringify({seed,ids,archive,machine}),{flag:'wx'})
 show('26 records. Logical backup verified',digest(read(file)))
}else{
 const bundle=JSON.parse(read(file))
 assert.notEqual(machine,bundle.machine)
 assert.equal(digest(bundle.archive.payload),bundle.archive.checksum)
 up('postgres')
 const restored=run('init',owner+`
 writeFileSync('/state/archive.json',JSON.stringify(input),{flag:'wx',mode:0o600})
 console.log(JSON.stringify(invoke('restore')))
`,bundle.archive)
 assert.equal(restored.grants,0)
 assert.equal(restored.restored,true)
 up()
 const result=run('api',helpers+`
 const {library,original,update,archive}=input.ids
 const read=record=>({op:'read',record})
 const grant={library,login:a.login}
 const denied=async()=>assert.rejects(call(read(original[1].r)),{status:404})
 await denied()
 await admin({op:'grant',...grant,role:'editor',actions:['read','retrieve','inject','write','compress','cross_reference']})
 for(const [i,expected] of original.entries()){
   const row=await call(read(expected.r))
   assert.equal(row.body,facts[i])
   for(const k of ['r','v','s','digest'])assert.equal(row[k],expected[k])
   await assert.rejects(other.call(read(expected.r)),{status:404})
 }
 assert.equal((await call(read(update))).body,facts[0]+'更正')
 const replay=await call({op:'archive',library,body:tool,event:'tool',...job})
 assert.equal(replay.record,archive)
 assert.ok(replay.replayed)
 await assert.rejects(call({...read(archive),task:'wrong'}),{status:404})
 assert.equal((await call({...read(archive),task:job.task})).body,tool)
 await admin({op:'revoke',...grant})
 await denied()
 print({originals:original.length,update:true,exactTool:true,replayed:true,revoked:true,deniedOther:original.length})
`,{seed:bundle.seed,ids:bundle.ids})
 show('restore verified',JSON.stringify(result),digest(read(file)))
}
