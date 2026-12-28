// Exercise the released SDK and container without using a project database or model.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {readFileSync as read,writeFileSync as write,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'

const [path,output]=process.argv.slice(2)
assert.ok(path&&output&&!existsSync(output),'Expected an installed beta.8 host directory and a new JSON path')
const host=resolve(path),hash=b=>createHash('sha256').update(b).digest('hex')
const source=read(join(host,'compose.yaml'))
assert.equal(hash(source),'d3eefaca84213f471325bfcf49f1bf32920f6f546b90a0e242b764ed1d334deb')
const sdk=join(host,'node_modules/pcre-runtime/modules/sdk/dist/index.js')
assert.equal(hash(read(sdk)),'a2a8be8070f4fa540742e902bfeae4a98842d9c61aa0231a2cbdcd8e57b2cd6b')
const {Client}=await import(pathToFileURL(sdk))
const project='pcre-fields-'+randomBytes(9).toString('hex')
const dir=mkdtempSync(join(tmpdir(),'pcre-fields-'))
write(join(dir,'compose.yaml'),source)
write(join(dir,'probe.yaml'),'services:\n  api:\n    environment:\n      PCRE_TIMING: "1"\n  postgres:\n    command: [postgres, -c, shared_preload_libraries=pg_stat_statements]\n')
const docker=(...args)=>execFileSync('docker',args,{cwd:dir,windowsHide:true,timeout:220000,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,PCRE_HOST_PORT:'0'}}).trim()
const compose=(...args)=>docker('compose','-p',project,'-f','compose.yaml','-f','probe.yaml',...args)
const sql=q=>compose('exec','-T','postgres','psql','-XAt','-U','pcre','-d','pcre','-v','ON_ERROR_STOP=1','-c',q)
const volumes=()=>docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project)
const image=docker('image','inspect','--format','{{.Id}}','pcre-runtime:2.0.0-beta.8')
assert.ok(['sha256:986249fb9c74a2d7dbc65cf88912f8ee23721e2ca153012988b7562c1c41ed98','sha256:674ec157c2305fd16151d30bb192b322cd901f2b296bbbdec55519459ce77e02'].includes(image))
assert.equal(compose('ps','-aq'),'')
assert.equal(volumes(),'')
const report={started:new Date(),driver:hash(read(new URL(import.meta.url))),project,compose:hash(source),image,sdk:hash(read(sdk)),exit:1,
 scope:'Isolated beta.8, generated Chinese field lookups via HTTP SDK with durable commits. SQL counts are top-level pg_stat_statements calls scoped to the data role. No external models or production traffic.',profiles:[]}
const names=['青柏网关','雪松网关','白杨网关']
const key='连接超时'
const padding='。'+('设备交接，通道复核。'.repeat(16))
const now=()=>performance.now()
const login='v2_dsh'
let stage='boot'
try{
 compose('up','-d','--no-build','--wait','--wait-timeout','180')
 assert.equal(docker('inspect','--format','{{.Image}}',compose('ps','-q','api')),image)
 const addr=compose('port','api','43872')
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const url='http://'+addr
 const identity=name=>compose('exec','-T','api','node','docker/identity.mjs',name)
 const control=identity('control')
 const client=new Client(url,JSON.parse(identity('dsh')).PCRE_KEY)
 const other=new Client(url,JSON.parse(identity('codex')).PCRE_KEY)
 const admin=async data=>{
   const r=await fetch(url+'/v2/control',{method:'POST',redirect:'error',headers:{authorization:'Bearer '+control,'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(30000)})
   assert.equal(r.status,200,data.op)
   return r.json()
 }
 sql('CREATE EXTENSION pg_stat_statements')
 report.durability=sql("select current_setting('fsync'),current_setting('full_page_writes'),current_setting('synchronous_commit'),current_setting('pg_stat_statements.track')")
 assert.equal(report.durability,'on|on|on|top')
 const counters=()=>JSON.parse(sql("select json_build_object('all',sum(calls),'frames',sum(calls) filter(where query like '%candidate_frame(%' or query like '%candidate_rows(%'),'readback',sum(calls) filter(where query like 'SELECT * FROM original WHERE r=ANY%'),'commits',sum(calls) filter(where query='COMMIT'),'rollbacks',sum(calls) filter(where query='ROLLBACK')) from pg_stat_statements where dbid=(select oid from pg_database where datname=current_database()) and userid='v2_dsh'::regrole and toplevel"))
 const delta=(x,y)=>Object.fromEntries(Object.entries(y).map(([k,v])=>[k,(v??0)-(x[k]??0)]))
 for(const size of [32,320,1280]){
  const area='size'+size
  stage=area+' seed'
  const {l:library}=await admin({op:'create',harness:'dsh',project:area,partition:'index',topic:'net'})
  await admin({op:'grant',library,login,role:'editor',actions:['read','write','retrieve','inject','cross_reference']})
  const sample={size,changes:[],epochs:[],controls:[]}
  report.profiles.push(sample)
  const save=async(event,body,parent)=>client.call({op:'save',library,event,body,parent,source:'settings/'+event.split('-')[0]+'.txt'})
  const current=[]
  const advance=async(i,revision)=>{
   const body=names[i]+'的'+key+'为'+(1000+revision*100+i)+'毫秒'+padding
   assert.equal(Math.ceil([...body].length/96),2)
   const parent=current[i]?.record
   const t=now()
   const {record}=await save('setting'+i+'-'+revision,body,parent)
   const elapsed=now()-t
   current[i]={body,record}
   sample.changes.push({revision,i,parent,record,digest:hash(body),elapsed})
  }
  for(let i=0;i<names.length;i++)await advance(i,0)
  let rest=size-6
  for(let i=0;rest>0;i++){
   const n=Math.min(rest,16)
   const noise='其他站点的备件编号为'+size+'-'+i+'。'
   await save('noise'+i,noise.padEnd(n*96,'杂'))
   rest-=n
  }
  const context=async indices=>{
   const query=indices.map(i=>names[i]).join('和')+'的'+key+'是多少？'
   const t=now()
   let spans
   const x=await client.call({op:'context',project:area,task:'fields',current:query,query,window:8192,reserve:512,limit:6},s=>spans=s)
   const sdk=now()-t
   const refs=x.parts.filter(r=>r.record)
   assert.equal(x.admission?.kind,'attributes',JSON.stringify([area,x.admission,query]))
   assert.equal(spans.candidates,size)
   assert.equal(x.historyDecision.searches,1)
   assert.equal(x.admission.batches,1)
   assert.equal(x.admission.returned,indices.length)
   assert.equal(refs.length,indices.length)
   assert.deepEqual(x.gaps,[])
   assert.deepEqual(x.conflicts,[])
   for(const i of indices){
    const ref=refs.find(r=>r.record===current[i].record)
    assert.ok(ref&&ref.source&&ref.version)
    assert.equal(ref.text,current[i].body)
   }
   return {sdk,spans,ids:refs.map(r=>r.record),batches:x.admission.batches,read:x.admission.returned}
  }
  stage=area+' initial check'
  const both=()=>context([0,1,2])
  sample.controls.push({phase:'initial',request:await both()})
  for(const workers of [1,4]){
   for(let revision=1;revision<=3;revision++){
    const epoch={workers,revision,groups:[]}
    sample.epochs.push(epoch)
    stage=area+' update'
    await advance((revision+workers)%3,revision+workers*10)
    epoch.afterUpdate=await both()
    assert.equal(epoch.afterUpdate.spans.rankingHit,0)
    if(revision===2){
     const t=now()
     const {generation}=await admin({op:'rebuild',library})
     epoch.rebuilt={generation,ms:now()-t,request:await both()}
     assert.equal(epoch.rebuilt.request.spans.rankingHit,0)
    }
    const order=(revision+workers)%2?['split','joint']:['joint','split']
    for(const mode of order){
     stage=area+' '+mode
     const group={mode,n:workers===1?10:5,rounds:[]}
     epoch.groups.push(group)
     const before=counters(),start=now()
     const finished=await Promise.allSettled(Array.from({length:workers},async(_,worker)=>{
      for(let i=0;i<group.n;i++){
       const begin=now()
       const calls=mode==='joint'?[await both()]:[await context([0]),await context([1]),await context([2])]
       group.rounds.push({worker,i,ms:now()-begin,calls})
      }
     }))
     group.duration=now()-start
     group.sql=delta(before,counters())
     for(const r of finished)if(r.status==='rejected')throw r.reason
     const count=workers*group.n*(mode==='joint'?1:3)
     assert.equal(group.sql.frames,count)
     assert.equal(group.sql.readback,count)
     assert.equal(group.sql.commits,count)
     assert.equal(group.sql.rollbacks,0)
     console.log(size,workers,revision,mode,group.rounds.length,group.sql.all,group.sql.frames,Math.round(group.duration))
    }
   }
  }
  stage=area+' partial coverage, budget and scope'
  const queryAll=names.join('和')+'的'+key+'是多少？'
  const guarded=async(extra,expected,kind)=>{
   let spans
   const x=await client.call({op:'context',project:area,task:'fields',current:queryAll,query:queryAll,window:8192,reserve:512,limit:6,...extra},s=>spans=s)
   assert.equal(x.admission?.kind,kind)
   const refs=x.parts.filter(r=>r.record)
   assert.deepEqual(refs.map(r=>r.record).sort(),expected.map(i=>current[i].record).sort())
   for(const ref of refs)assert.equal(current.find(c=>c.record===ref.record)?.body,ref.text)
   const result={kind,spans,records:refs.map(r=>r.record),gaps:x.gaps,conflicts:x.conflicts}
   sample.controls.push({phase:'guard',...result})
   return result
  }
  const warm=await guarded({},[0,1,2],'attributes')
  if(size>1024)assert.equal(warm.spans.rankingHit,1)
  const budget=await guarded({evidenceBudget:1},[],'budget')
  assert.equal(budget.gaps.length,3)
  const separate=await guarded({task:'unrelated'},[0,1,2],'attributes')
  assert.equal(separate.spans.rankingHit,0)
  const partial=await guarded({supplied:[current[0].body]},[1,2],'attributes')
  assert.equal(partial.spans.rankingHit,0)
  await guarded({},[0,1,2],'attributes')
  const clash=await save('dispute',names[1]+'的'+key+'为99秒。')
  const conflict=await guarded({},[],'conflict')
  assert.equal(conflict.spans.rankingHit,0)
  assert.equal(conflict.conflicts.length,1)
  assert.ok(conflict.conflicts[0].records.includes(clash.record))
  const repeat=await guarded({},[],'conflict')
  assert.deepEqual(repeat.conflicts,conflict.conflicts)
  if(size>1024)assert.equal(repeat.spans.rankingHit,1)
  await save('withdrawn','本次争议已经撤回。',clash.record)
  const resolved=await guarded({},[0,1,2],'attributes')
  assert.equal(resolved.spans.rankingHit,0)
  await guarded({},[0,1,2],'attributes')
  stage=area+' isolation'
  for(const item of current){
   assert.equal((await client.call({op:'read',record:item.record})).body,item.body)
   await assert.rejects(other.call({op:'read',record:item.record}),{status:404})
  }
  await admin({op:'revoke',library,login})
  for(const item of current)await assert.rejects(client.call({op:'read',record:item.record}),{status:404})
  const query=names.join('和')+'的'+key+'是多少？'
  const result=await client.call({op:'context',project:area,task:'fields',current:query,query,window:8192,reserve:512,limit:6})
  assert.equal(result.parts.filter(r=>r.record).length,0)
  sample.revoked=true
 }
 report.exit=0
}catch(e){
 report.failed={stage,code:e.code,message:String(e.message).split('\n')[0].slice(0,180),line:e.stack?.split('\n').find(s=>s.includes('check-fields.'))}
 console.error(report.failed)
}finally{
 try{
  compose('down','-v','--timeout','30')
  report.cleaned=compose('ps','-aq')===''&&volumes()===''
 }finally{
  if(!report.cleaned)report.exit=1
  report.finished=new Date()
  write(output,JSON.stringify(report)+'\n',{flag:'wx'})
  if(report.cleaned)rmSync(dir,{recursive:true,force:true,maxRetries:3})
  process.exitCode=report.exit
 }
}
