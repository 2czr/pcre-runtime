import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync as read,writeFileSync as write,existsSync,renameSync} from 'node:fs'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'

const [archive,output]=process.argv.slice(2)
assert.ok(output&&!existsSync(output))
const zip=resolve(archive)
const hash=b=>createHash('sha256').update(b).digest('hex')
const dir=mkdtempSync(join(tmpdir(),'pcre acceptance '))
const windows=process.platform==='win32'
const opts={cwd:dir,encoding:'utf8',env:{...process.env,PCRE_HOST_PORT:'0'},windowsHide:true,timeout:285000,stdio:['ignore','pipe','pipe']}
const run=(cmd,args,extra)=>execFileSync(cmd,args,{...opts,...extra}).trim()
if(windows)run('tar.exe',['-xf',zip])
else run('unzip',['-q',zip])
const report={started:new Date(),zip:hash(read(zip)),script:hash(read(new URL(import.meta.url))),exit:1}
const [shell,args]=windows?['cmd.exe',['/d','/c','install.cmd']]:['sh',['install.sh']]
const install=()=>{
 const log=run(shell,args)
 assert.ok(log.includes('PCRE is running'),'installer stopped before starting the API')
 return log
}
const docker=(...args)=>run('docker',args)
let project
const compose=(...args)=>docker('compose','-p',project,'-f','compose.yaml',...args)
const api=()=>compose('ps','-q','api')
const db=()=>compose('ps','-q','postgres')
const ruleText=['只读核对。','仅允许查看，不得转发。']
let stage='first install'
try{
 const initial=install()
 project=read(join(dir,'.env'),'utf8').match(/^COMPOSE_PROJECT_NAME=(pcre-b8-[0-9a-f]{32})\r?\n/)[1]
 assert.match(project,/^pcre-b8-[a-f0-9]{32}$/)
 assert.match(initial,/PCRE is running/)
 const database=db()
 assert.ok(database)
 const origin=()=>{
   const endpoint=compose('port','api','43872')
   assert.match(endpoint,/^127\.0\.0\.1:\d+$/)
   return 'http://'+endpoint
 }
 let address=origin()
 report.console=(await fetch(address+'/')).status
 assert.equal(report.console,200)
 const key=name=>compose('exec','-T','api','node','docker/identity.mjs',name)
 const control=key('control'),client=JSON.parse(key('codex')).PCRE_KEY
 async function call(op,data,admin=false,status=200){
   const res=await fetch(address+'/v2/'+(admin?'control':'execute'),{method:'POST',headers:{
    'content-type':'application/json',authorization:'Bearer '+(admin?control:client)},
    body:JSON.stringify({op,...data}),redirect:'error',signal:AbortSignal.timeout(20000)})
   assert.equal(res.status,status,op+' status '+res.status)
   return res.json()
 }
 stage='provision'
 const scope='demo',login='v2_codex'
 const {l:library}=await call('create',{project:scope,harness:'codex',partition:'rules',topic:'operator'},true)
 await call('grant',{login,library,role:'editor',actions:['read','write','retrieve','inject']},true)
 const pins=[]
 for(const [i,body] of ruleText.entries()){
   const {record}=await call('save',{library,source:'installer',event:'policy'+i,body})
   pins.push({record,digest:hash(body)})
 }
 const file=join(dir,'policies.json')
 const policy=i=>JSON.stringify([{login,policies:[{project:scope,requireRules:true,rules:[pins[i]]}]}])
 const ctx={project:scope,query:'查看状态',current:'查看状态',task:'verify',window:4096,reserve:512,delivery:{history:'search'}}
 const system=async()=> (await call('context',ctx)).delivery.stable.system
 stage='bind'
 write(file,policy(0),{flag:'wx'})
 install()
 address=origin()
 assert.ok(existsSync(join(dir,'.policy-enabled')))
 const bound=api()
 assert.ok(bound)
 assert.equal(await system(),ruleText[0])
 report.first=true
 stage='update'
 const swap=join(dir,'next.json')
 write(swap,policy(1),{flag:'wx'})
 renameSync(swap,file)
 install()
 address=origin()
 const updated=api()
 const value=await system()
 report.replaced=updated!==bound
 report.databasePreserved=database===db()
 report.afterChange=ruleText.indexOf(value)
 assert.equal(report.afterChange,1,'running API must use the new rule after reinstall')
 assert.ok(report.databasePreserved&&report.replaced)
 stage='repeat'
 install()
 address=origin()
 assert.equal(api(),updated)
 assert.equal(db(),database)
 assert.equal(await system(),ruleText[1])
 report.idempotent=true
 stage='revoke'
 await call('revoke',{login,library},true)
 await call('context',ctx,false,422)
 await call('context',{...ctx,delivery:undefined},false,400)
 report.revoked=true
 stage='missing'
 renameSync(file,swap)
 const fail=spawnSync(shell,args,opts)
 assert.notEqual(fail.status,0)
 assert.match(fail.stdout+fail.stderr,/Missing policies.json/)
 report.missingRejected=true
 report.exit=0
}catch(e){
 report.failure={stage,code:e.code,message:e.code==='ERR_ASSERTION'?e.message.slice(0,140):'check failed'}
 if(e.stderr)console.error(String(e.stderr).split(/\r?\n/).filter(l=>/error|failed|invalid|unhealthy/i.test(l)).slice(-3))
}finally{
 if(project&&/^pcre-b8-[a-f0-9]{32}$/.test(project)){
  compose('down','-v','--timeout','30')
  report.cleaned=compose('ps','-aq')===''&&docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project)===''
  if(!report.cleaned)report.exit=1
 }
 report.finished=new Date()
 write(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
 console.log(report)
 process.exitCode=report.exit
}
