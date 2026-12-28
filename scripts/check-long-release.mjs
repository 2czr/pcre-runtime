import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtempSync,readFileSync as read,writeFileSync as write,appendFileSync as append} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {mkdirSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'

// Use the public archive as the only input. No project database, account or model is needed.
const hash=b=>createHash('sha256').update(b).digest('hex')
const stats=arr=>{
 const x=arr.slice().sort((a,b)=>a-b)
 const q=p=>Math.round(x[Math.ceil(x.length*p)-1]*1000)/1000
 return {n:x.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)}
}
const [archive,destination,...extra]=process.argv.slice(2)
assert.ok(archive&&destination&&(!extra.length||(extra.length===1&&extra[0]==='--offline')),
 'Usage: node scripts/check-long-release.mjs <full.zip> <new-report-directory> [--offline]')
const path=resolve(archive), archiveInfo={hash:'846a49f611c81fcb7210b245f00b423266bd513364159d75e826dc296438c0b9'}
assert.equal(hash(read(path)),archiveInfo.hash,'Expected the unmodified beta.6 ZIP')
const label='long-release', root=resolve(destination)+'/'
mkdirSync(resolve(destination))
const dir=mkdtempSync(join(tmpdir(),'pcre-release-check-'))
const windows=process.platform==='win32'
const opts={cwd:dir,windowsHide:true,timeout:280000,encoding:'utf8',env:{...process.env,PCRE_HOST_PORT:'0'},stdio:['ignore','pipe','pipe']}
for(const k of ['COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES','COMPOSE_DISABLE_ENV_FILE','COMPOSE_FILE','PCRE_POLICY_SHA256'])delete opts.env[k]
const exec=(cmd,...args)=>execFileSync(cmd,args,opts).trim()
const docker=(...a)=>exec('docker',...a)
let instance
const compose=(...a)=>docker('compose','-p',instance,'-f','compose.yaml',...a)
function instanceName(){
 return read(join(dir,'.env'),'utf8').match(/^COMPOSE_PROJECT_NAME=(pcre-b6-[0-9a-f]{32})\r?\n/)[1]
}
async function run(){
if(windows)exec('tar.exe','-xf',path)
else exec('unzip','-q',path)
assert.ok(!existsSync(join(dir,'.env')))
const files=Object.fromEntries(read(join(dir,'SHA256SUMS'),'utf8').trim().split(/\r?\n/).map(line=>{
 const [sha,file]=line.split('  ')
 assert.equal(hash(read(join(dir,file))),sha)
 return [file,sha]
}))
assert.equal(Object.keys(files).length,18)
const ci=['ci','--ignore-scripts','--no-fund','--no-audit',...extra]
if(windows)exec('cmd.exe','/d','/c','npm.cmd',...ci)
else exec('npm',...ci)
const release={version:'2.0.0-beta.6'}
const tgz='pcre-runtime-'+release.version+'.tgz'
assert.equal(files[tgz],'93ba57a50cc4b3069e49671305b46cc1001eda666ead325b05cb64059e6cc921')
const tar=windows?'tar.exe':'tar'
mkdirSync(join(dir,'original'))
exec(tar,'-xzf',tgz,'-C','original')
const original=join(dir,'original','package')
const base=join(dir,'node_modules/pcre-runtime')
const mcp=join(base,'modules/mcp/dist/index.js')
const {projectResponses,projectRequest,readToolResult}=await import(pathToFileURL(join(base,'modules/dsh/dist/index.js')))
const {exampleRule,withExamples}=await import(pathToFileURL(join(dir,'examples/approved-examples.mjs')))
const assets=exec(tar,'-tzf',tgz).split(/\r?\n/).sort().map(relative=>{
 assert.ok(relative.startsWith('package/'))
 const file=relative.slice('package/'.length)
 return {file:'node_modules/pcre-runtime/'+file,sha:hash(read(join(original,file)))}
})
assert.equal(assets.length,99)
for(const file of ['install.cmd','install.sh','compose.yaml','compose.policy.yaml','scripts/seven-drill.mjs','tests/approved-examples.mjs'])assets.push({file,sha:files[file]})
assert.equal(new Set(assets.map(a=>a.file)).size,105)
for(const [i,a] of assets.entries()){
 const b=read(join(dir,a.file))
 assert.equal(hash(b),a.sha)
 a.bytes=b.length
 a.name='文件'+String(i+1).padStart(3,'0')
 a.query=a.name+'的大小是多少？核对 '+a.file
 a.fact=a.name+'的大小为'+a.bytes+'字节。'
}
const project='release-audit',session='verify-'+label,task=hash(session)
const roles=['rules','current','history','tools','index','workspace','governance']
const instructions=['只读核验，保留来源和摘要。','更正：同时保留每个文件的字节数，禁止修改文件。']
const examples=[{request:'配置文件的大小是多少？',response:'请以已授权的原文和文件读数为准。'}]
const rules=instructions.map(s=>exampleRule(s,examples))
const tool={name:'review.inspect',description:'只读核对发布清单、文件摘要及字节数',parameters:{type:'object',properties:{file:{type:'string'}},required:['file']}}
const ns={type:'namespace',name:'review',tools:[{...tool,type:'function',name:'inspect'}]}
const report={label,started:new Date(),files,zip:archiveInfo.hash,driver:hash(read(new URL(import.meta.url))),assets,roles,rules,project,task,
 scope:'Actual beta.6 public installer files and Docker. Two real stdio MCP servers with host adapter projections. Local read-only checks, no native UI, no external model, production or independent sign-off.',actors:[],rpc:[],exit:1}
const journal=root+label+'-journal.jsonl'
write(journal,JSON.stringify({assets,rules,driver:report.driver})+'\n',{flag:'wx'})
let address,adminKey,stage='start'
const key=name=>compose('exec','-T','api','node','docker/identity.mjs',name)
function install(){
 let log
 try{log=windows?exec('cmd.exe','/d','/c','install.cmd'):exec('sh','install.sh')}
 finally{
  if(existsSync(join(dir,'.env'))){
   const name=instanceName()
   if(instance)assert.equal(instance,name)
   instance=name
  }
 }
 assert.ok(log.includes('PCRE is running'))
 const url=compose('port','api','43872')
 assert.match(url,/^127\.0\.0\.1:\d+$/)
 address='http://'+url
 adminKey=key('control')
 const database=compose('ps','-q','postgres')
 assert.ok(database)
 if(!report.database)report.database=hash(database)
 else assert.equal(report.database,hash(database))
}
async function admin(data){
 const r=await fetch(address+'/v2/control',{method:'POST',headers:{authorization:'Bearer '+adminKey,'content-type':'application/json'},
  body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(30000)})
 assert.equal(r.status,200,data.op)
 return r.json()
}
async function start(actor){
 const child=spawn(process.execPath,[mcp],{cwd:dir,windowsHide:true,stdio:['pipe','pipe','ignore'],
  env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,PCRE_URL:address,PCRE_KEY:JSON.parse(key(actor.harness)).PCRE_KEY}})
 const reader=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
 let seq=0
 async function rpc(method,params){
  const id=++seq
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const timer=setTimeout(()=>child.kill(),60000)
  try{
   const line=await reader.next()
   assert.ok(!line.done,'MCP ended')
   const result=JSON.parse(line.value)
   assert.equal(result.id,id)
   assert.ok(result.result,method)
   return result.result
  }finally{clearTimeout(timer)}
 }
 actor.close=async()=>{
  if(child.exitCode!==null||child.signalCode)return
  const exit=once(child,'exit')
  child.stdin.end()
  const timer=setTimeout(()=>child.kill(),12000)
  try{const [code]=await exit;assert.equal(code,0)}finally{clearTimeout(timer)}
 }
 const init=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'release-check',version:'1'}})
 assert.equal(init.serverInfo.version,release.version)
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
 const tools=await rpc('tools/list',{})
 assert.equal(tools.tools[0].name,'pcre')
 actor.starts++
 actor.client={call:async data=>{
  const t=performance.now()
  const result=await rpc('tools/call',{name:'pcre',arguments:data})
  const value=JSON.parse(result.content[0].text)
  report.rpc.push({harness:actor.harness,op:data.op,ms:performance.now()-t,status:result.isError?value.status:200})
  if(result.isError)throw Object.assign(Error(value.error),{status:value.status})
  if(data.op==='context'){
    assert.deepEqual(result.structuredContent,value)
    actor.last=value
  }
  return value
 }}
}
async function provision(a){
 const {login,harness}=a
 assert.deepEqual((await admin({op:'inventory',harness})).partitions.map(p=>p.name).sort(),[...roles].sort())
 for(const name of roles){
  const {l}=await admin({op:'create',harness,project,topic:name,partition:name})
  await admin({op:'grant',library:l,login,role:'editor',actions:['read','write','retrieve','inject','compress','cross_reference']})
  a.libs[name]=l
 }
 const put=async(name,event,body,parent)=>{
  const {record}=await a.client.call({op:'save',library:a.libs[name],source:'release-manifest',event,body,parent})
  return {record,digest:hash(body)}
 }
 a.rule=await put('rules','rule0',rules[0])
 a.tool=await put('tools','tool',JSON.stringify(tool))
 for(const name of ['current','governance','workspace'])await put(name,'negative',assets[0].name+'的大小为9999999字节。')
 for(const [i,asset] of assets.entries())a.facts.push(await put('index','size'+i,asset.fact))
 await admin({op:'historyPolicy',harness,expected:0,settings:{hot:1,high:35}})
}

const actors=['codex','dsh'].map(harness=>({harness,login:'v2_'+harness,libs:{},starts:0,facts:[],turns:[],rows:[],handles:[],checkpoints:[]}))
async function bind(){
 for(const a of actors)await a.close()
 write(join(dir,'policies.json'),JSON.stringify(actors.map(a=>({login:a.login,policies:[{project,requireRules:true,
   rules:[a.rule],tools:[{...a.tool,name:tool.name}],knowledgeLibraries:[a.libs.index]}]}))))
 install()
 for(const a of actors)await start(a)
}
const ctx=(a,op,extra={})=>a.client.call({op,project,task,library:a.libs.history,...extra})
async function checkHandle(a,i){
 const handle=a.handles[i]
 const raw=await readToolResult(a.client,handle)
 const info=JSON.parse(a.harness==='codex'?raw:raw[0].text)
 const {file,sha,bytes}=assets[i]
 assert.deepEqual(info,{file,sha,bytes})
 return handle.record
}
async function turn(a,i){
 const t=performance.now(),codex=a.harness==='codex',item=assets[i],revision=i>=50?1:0
 const question=item.query,history=a.libs.history
 const list=[...a.turns,question],window=65536,reserve=1024
 const options={window,reserve,archiveTools:[tool.name],onToolReceipt:h=>a.handles.push(h)}
 const body=codex?{input:list.map(text=>({role:'user',content:[{type:'input_text',text}]})),tools:[ns]}:
  {provider:'pcre-deepseek',sessionId:session,model:'local',messages:list.map(text=>({role:'user',source:{kind:'user'},content:[{type:'text',text}]})),tools:[tool]}
 const projectTurn=b=>codex?projectResponses(b,a.client,{...options,thread:session,project,library:history,turns:list.map(hash),managedNamespaces:[ns]}):
  projectRequest(b,a.client,{...options,tools:[tool.name],archiveLibrary:history},project)
 const dispatch=withExamples({project:projectTurn,instructions:instructions[revision],examples,window,reserve,
  harness:a.harness,measure:m=>Buffer.byteLength(JSON.stringify(m))+96})
 const result=await dispatch(body)
 const content=(result.input??result.messages).at(-1).content
 assert.equal(content[0].text,question)
 assert.equal((result.instructions??result.system),rules[revision])
 assert.deepEqual(result.tools,codex?[ns]:[tool])
 const refs=a.last.delivery.dynamic.references
 assert.equal(refs.length,1,'missing or ambiguous evidence '+i)
 assert.equal(refs[0].record,a.facts[i].record)
 assert.equal(refs[0].text,item.fact)
 assert.ok(content[1].text.includes(refs[0].record))
 assert.ok(!JSON.stringify(result).includes('9999999字节'))
 const received=performance.now()
 const bytes=read(join(dir,item.file))
 assert.equal(hash(bytes),item.sha)
 const output=JSON.stringify({file:item.file,sha:hash(bytes),bytes:bytes.length})
 const call='audit'+i,args=JSON.stringify({file:item.file})
 if(codex)body.input.push({type:'function_call',namespace:'review',name:'inspect',arguments:args,call_id:call},
   {type:'function_call_output',call_id:call,output})
 else body.messages.push({role:'assistant',content:[],toolCalls:[{id:call,name:tool.name,arguments:args}]},
   {role:'toolResult',toolCallId:call,content:[{type:'text',text:output}]})
 const final=await dispatch(body)
 assert.equal(a.handles.length,i+1)
 assert.ok(JSON.stringify(final).includes(item.sha))
 const record=await checkHandle(a,i)
 const row={i,revision,hash:item.sha,record,source:refs[0].source,version:refs[0].version,evidence:refs[0].record,
  trace:hash(JSON.stringify(final)),ms:performance.now()-t,first:received-t}
 a.turns.push(question)
 a.rows.push(row)
 append(journal,JSON.stringify({harness:a.harness,...row})+'\n')
}
async function checkpoint(a){
 const snap=await ctx(a,'restoreWindow',{budget:150000})
 assert.deepEqual(snap.rows.map(r=>r.body),a.turns.slice(0,-1))
 assert.equal(await checkHandle(a,0),a.handles[0].record)
 const other=actors.find(b=>b!==a)
 await assert.rejects(readToolResult(other.client,a.handles[0]),{status:404})
 await assert.rejects(a.client.call({op:'read',record:a.handles[0].record,project,task:'other'}),{status:404})
 a.checkpoints.push({turn:a.rows.length,restored:snap.rows.length,first:snap.rows[0].digest,otherDenied:true})
}
async function finish(a){
 const {login,harness}=a
 const req={op:'context',project,task,current:assets[0].query,query:assets[0].query,window:4096,reserve:512,delivery:{tools:[tool]}}
 const check=()=>a.client.call(req)
 const current=await check()
 assert.equal(current.delivery.stable.system,rules[1])
 assert.equal(current.delivery.dynamic.references[0].record,a.facts[0].record)
 const index=(await admin({op:'inventory',harness})).partitions.find(p=>p.name==='index')
 const next=await admin({op:'partition',harness,name:index.name,expected:index.revision,enabled:true,
  cap:1,floor:0,threshold:index.threshold,priority:index.priority})
 assert.equal((await check()).delivery.dynamic.references.length,0)
 await admin({op:'rollback',harness,name:index.name,expected:next.revision,revision:index.revision})
 assert.equal((await check()).delivery.dynamic.references[0].record,a.facts[0].record)
 const last='关闭核对任务，保留原文。'
 const list=[...a.turns,last]
 if(harness==='codex')await projectResponses({input:list.map(text=>({role:'user',content:[{type:'input_text',text}]}))},a.client,
   {window:65536,reserve:1024,thread:session,project,library:a.libs.history,turns:list.map(hash)})
 else await projectRequest({provider:'pcre-deepseek',model:'local',sessionId:session,messages:list.map(text=>({role:'user',source:{kind:'user'},content:[{type:'text',text}]}))},
   a.client,{window:65536,reserve:1024,archiveLibrary:a.libs.history},project)
 const snap=await ctx(a,'restoreWindow',{budget:150000})
 assert.deepEqual(snap.rows.map(r=>r.body),assets.map(r=>r.query))
 const ended=await ctx(a,'endTask',{generation:snap.generation})
 assert.ok(ended.ended&&ended.originalsRetained)
 await assert.rejects(ctx(a,'restoreWindow',{budget:150000}),{status:404})
 for(const row of a.rows)assert.equal(await checkHandle(a,row.i),row.record)
 for(const part of ['index','tools','rules','history']){
  await admin({op:'revoke',login,library:a.libs[part]})
  if(part==='index')assert.equal((await check()).delivery.dynamic.references.length,0)
  if(part==='tools')assert.equal((await check()).delivery.stable.tools.length,0)
  if(part==='rules')await assert.rejects(check(),{status:422})
  if(part==='history')await assert.rejects(readToolResult(a.client,a.handles[0]),{status:404})
 }
 const trace={rows:[]},pages=[]
 let after=0
 for(;;){
  const {rows}=await admin({op:'trace',harness,project,task,login,after})
  assert.ok(rows.length<=200)
  for(const event of rows){
   const n=Number(event.n)
   assert.ok(Number.isSafeInteger(n)&&n>after)
   after=n
  }
  pages.push({count:rows.length,after,digest:hash(JSON.stringify(rows))})
  trace.rows.push(...rows)
  if(rows.length<200)break
 }
 assert.equal(trace.rows.filter(x=>x.stage==='endTask').length,1)
 for(const row of a.rows){
   assert.ok(trace.rows.some(x=>x.stage==='context'&&x.records.some(r=>r.record===row.evidence)))
   assert.ok(trace.rows.some(x=>x.stage==='archive'&&x.record===row.record&&x.verified))
 }
 const stages=trace.rows.reduce((acc,r)=>{acc[r.stage]=(acc[r.stage]??0)+1;return acc},{})
 return {harness,starts:a.starts,checkpoints:a.checkpoints,rows:a.rows,restored:snap.rows.length,retained:a.handles.length,
  trace:trace.rows.length,pages,stages,replaced:a.replaced,revoked:true,rollback:true,ended:true,
  latency:stats(a.rows.map(r=>r.ms)),first:stats(a.rows.map(r=>r.first))}
}
try{
 install()
 stage='provision'
 for(const a of actors){await start(a);await provision(a)}
 stage='bind'
 await bind()
 for(let i=0;i<105;i++){
  if(i===50){
   stage='revision'
   for(const a of actors){
    const {record}=await a.client.call({op:'save',library:a.libs.rules,event:'rule1',body:rules[1],source:'release-manifest',parent:a.rule.record})
    a.rule={record,digest:hash(rules[1])}
    await assert.rejects(a.client.call({op:'context',task,project,query:assets[i].query,current:assets[i].query,window:4096,reserve:512,delivery:{tools:[tool]}}),{status:422})
    a.replaced=true
   }
   await bind()
  }
  for(const a of i%2?actors.slice().reverse():actors){
   stage=a.harness+' '+i
   await turn(a,i)
   if([19,49,50,99,104].includes(i))await checkpoint(a)
  }
  if(i%10===0||i===49||i===104)console.log('Both MCP clients',i+1,new Date())
 }
 for(const a of actors){stage='end '+a.harness;report.actors.push(await finish(a))}
 report.exit=0
}catch(e){
 report.failure={stage,status:e.status,code:e.code,message:String(e.message).slice(0,165),line:e.stack.split('\n').find(l=>l.includes('check-long-release'))}
 console.error(report.failure)
}finally{
 const stops=await Promise.allSettled(actors.map(a=>a.close?.()))
 if(stops.some(s=>s.status==='rejected'))report.exit=1
 if(instance&&/^pcre-b6-[a-f0-9]{32}$/.test(instance)){
  compose('down','-v','--timeout','30')
  report.cleaned=compose('ps','-aq')===''&&docker('volume','ls','-q','--filter','label=com.docker.compose.project='+instance)===''
  if(!report.cleaned)report.exit=1
 }
 report.finished=new Date()
 write(root+label+'.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'})
 console.log('outcome',report.exit,'MCP calls',report.rpc.length,'removed',report.cleaned)
 process.exitCode=report.exit
}
}
try{await run()}finally{rmSync(dir,{recursive:true,force:true,maxRetries:4})}
