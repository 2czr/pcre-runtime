// Use the downloaded beta.7 Compose file and installed SDK on a fresh isolated stack.
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readFileSync as read,writeFileSync as write,mkdtempSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
const hash=x=>createHash('sha256').update(x).digest('hex')
const round = (x) => Math.round(x * 1000) / 1000
const stats = (arr) => {
  const xs = arr.filter(Number.isFinite).sort((a, b) => a - b)
  const p = (q) => (xs.length ? round(xs[Math.ceil(q * xs.length) - 1]) : null)
  return { n: xs.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) }
}


const dir=resolve('artifacts')
const sdk=dir+'/client/node_modules/pcre-runtime/modules/sdk/dist/index.js'
const {Client}=await import(pathToFileURL(sdk))
const project='pcre-soak-'+randomBytes(7).toString('hex')
const override=mkdtempSync('artifacts/docker-')+'/test.yaml'
// Only expose timing headers on the temporary benchmark instance.
write(override,read('examples/compose.bulk.yaml','utf8').trimEnd()+'\n  api:\n    environment:\n      PCRE_TIMING: "1"\n')
const env={...process.env,PCRE_HOST_PORT:'0'}
const docker=(...args)=>execFileSync('docker',args,{env,windowsHide:true,encoding:'utf8',timeout:240000,stdio:['ignore','pipe','pipe']}).trim()
const compose=(...args)=>docker('compose','-p',project,'-f',dir+'/compose.yaml','-f',resolve(override),...args)
const sql=q=>compose('exec','-T','postgres','psql','-XAt','-v','ON_ERROR_STOP=1','-U','pcre','-d','pcre','-c',q)
const report={scope:'Synthetic workload on disposable Docker volumes. Interleaved library writes, beta.7 Docker. 4 ingestion workers, first 125 searches then 4 workers 1800 s, 100 ms think time. No production sign-off.',project,driver:hash(read(new URL(import.meta.url))),compose:hash(read(dir+'/compose.yaml')),sdk:hash(read(sdk)),override:read(override,'utf8'),exit:1,started:new Date(),samples:[],first:[],mixed:[]}
assert.equal(report.compose,'1fe4a6d3401fbebd160ae4786bd9a93786943271efceb1ae46789e0669f555b8')
assert.equal(compose('ps','-aq'),'')
assert.equal(docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project),'')
const products=['冷链箱','周转筐','储液罐','包装袋','陶瓷件','防潮箱','铝型材','木托盘','棉织物','连接器']
const issues=['交接资料缺页','门封出现变形','外观存在划痕','复称结果异常','标签印刷模糊']
function makeBody(i,j){
 let body='单据编号'+i+'-'+j+'。',left=80000-Buffer.byteLength(body)
 for(let n=0;left>120;n++){
  let line=n===190?'现场记录显示，'+products[j%10]+'在转运途中发现'+issues[Math.floor(j/10)]+'，请仓管安排复验。':''
  line+='工序'+n+'批次'+(i*50+j)+'检查原料归档，确认交接数量'+((n*19+i+j)%500)+'，等待复核后入库。'
  body+=line
  left-=Buffer.byteLength(line)
 }
 assert.ok(left>=0)
 return body+'验'.repeat(Math.floor(left/3))+' '.repeat(left%3)
}

const query=({i,j})=>({op:'search',mode:'allTerms',project:'plant'+Math.floor(i/5),topic:'batch'+i,limit:5,query:issues[Math.floor(j/10)]+' '+products[j%10]})
const summary=rows=>{
 const search=rows.filter(r=>r.op==='search')
 const result={}
 for(const field of ['core','sdk','retrieval','route','scan']){
  result[field]=stats(search.map(r=>r[field]))
  assert.equal(result[field].n,search.length)
 }
 result.pass=!!search.length&&result.core.p95<=30&&result.sdk.p95<=50
 result.load=Object.fromEntries(['read','save','search'].map(op=>[op,stats(rows.filter(r=>r.op===op).map(r=>r.sdk))]))
 console.log('measurements',result)
 return result
}
async function probe({report,client,libs,sql,admin,login,compose}){
 report.probe=hash(read(new URL(import.meta.url)))
 const {samples,first,mixed}=report
 assert.equal(samples.length,6250)
 assert.equal(new Set(samples.map(r=>r.record)).size,samples.length)
 const operation=async(n,worker)=>{
  const index=(n*379+worker*107)%samples.length
  const item=samples[index]
  const op=worker===0?'search':worker===3&&n%10===0?'save':'read'
  const data=op==='search'?query(item):op==='read'?{op,record:item.record}:
   {op,library:libs[item.i],event:'update-'+n,body:'追加入库事件'+n+'。',source:'synthetic'}
  let spans
  const before=performance.now()
  const r=await client.call(data,t=>spans=t)
  const sdk=performance.now()-before
  const row={index,worker,n,op,...spans,sdk}
  if(op==='search'){
   assert.equal(r.hits.length,1)
   const [hit]=r.hits
   assert.ok(hit.c&&hit.v&&hit.s)
   row.id=hit.r
   row.sha=hash(hit.body)
  }else if(op==='read'){
   row.id=r.r
   row.sha=hash(r.body)
  }else{
   assert.ok(r.record)
   row.id=r.record
   row.sha=hash(data.body)
  }
  if(op!=='save'){
   assert.equal(row.id,item.record)
   assert.equal(row.sha,item.digest)
  }
  return row
 }
 for(let n=0;n<125;n++)first.push(await operation(n,0))
 report.initial=summary(first)
 const start=performance.now(),duration=1800000
 let stop=false
 const results=await Promise.allSettled([0,1,2,3].map(async worker=>{
  try{
   for(let n=0;!stop&&performance.now()-start<duration;n++){
    const row=await operation(n,worker)
    mixed.push({...row,at:performance.now()-start})
    if(worker===0&&n%500===499)console.log('mixed',mixed.length,Math.round(performance.now()-start))
    await wait(100)
   }
  }catch(e){stop=true;throw e}
 }))
 for(const r of results)if(r.status==='rejected')throw r.reason
 report.duration=performance.now()-start
 assert.ok(report.duration>=duration)
 report.concurrent=summary(mixed)
 report.windows=Array.from({length:6},(_,i)=>{
  const rows=mixed.filter(r=>Math.min(5,Math.floor(r.at/300000))===i)
  const measures=summary(rows)
  assert.equal(new Set(rows.map(r=>r.worker)).size,4)
  assert.ok(measures.load.save.n>0)
  return {startMs:i*300000,operations:rows.length,...measures}
 })
 for(const w of [0,1,2,3])assert.ok(mixed.some(r=>r.worker===w&&r.at>duration-1000))
 const saved=mixed.filter(r=>r.op==='save')
 assert.ok(saved.length)
 report.persisted=Number(sql('select count(*) from original'))
 assert.equal(report.persisted,samples.length+saved.length)
 const boot=()=>Object.fromEntries(['api','postgres'].map(service=>{
  const id=compose('ps','-q',service)
  const [started,restarts,health]=docker('inspect','--format','{{.State.StartedAt}} {{.RestartCount}} {{.State.Health.Status}}',id).split(' ')
  assert.equal(restarts,'0')
  assert.equal(health,'healthy')
  return [service,{id,started,restarts,health}]
 }))
 report.beforeRestart=boot()
 const restart=performance.now()
 compose('stop','--timeout','60','api','postgres')
 assert.equal(compose('ps','-q','api','postgres'),'')
 compose('up','-d','--no-build','--wait','--wait-timeout','180')
 report.restartMs=performance.now()-restart
 report.afterRestart=boot()
 for(const k of ['api','postgres'])assert.notEqual(report.beforeRestart[k].started,report.afterRestart[k].started)
 assert.equal(Number(sql('select count(*) from original')),report.persisted)
 // Docker may reassign an ephemeral port on restart. Only send credentials
 // to the freshly resolved loopback binding of this project's API.
 const endpoint=compose('port','api','43872')
 assert.match(endpoint,/^127\.0\.0\.1:\d+$/)
 const next='http://'+endpoint
 report.portChanged=next!==client.url
 console.log('Port reassigned on restart',report.portChanged)
 client=new client.constructor(next,client.key)
 if(report.portChanged){
  const control=compose('exec','-T','api','node','docker/identity.mjs','control')
  admin=async x=>{
   const r=await fetch(next+'/v2/control',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
     headers:{authorization:'Bearer '+control,'content-type':'application/json'},body:JSON.stringify(x)})
   assert.equal(r.status,200)
   return r.json()
  }
 }
 for(let attempts=0;;attempts++){
  try{
   const r=await client.call({op:'read',record:samples[0].record})
   assert.equal(r.r,samples[0].record)
   assert.equal(hash(r.body),samples[0].digest)
   break
  }catch(e){
   if(attempts>=35||e.status||e.code==='ERR_ASSERTION')throw e
   await wait(1000)
  }
 }
 const expected=[...samples.map(r=>({id:r.record,sha:r.digest})),...saved]
 assert.equal(new Set(expected.map(r=>r.id)).size,report.persisted)
 const verified=report.verified=[]
 let nextIndex=0
 await parallel(async()=>{
  while(nextIndex<expected.length){
   const i=nextIndex++,{id,sha}=expected[i]
   const t=performance.now()
   const row=await client.call({op:'read',record:id})
   const digest=hash(row.body)
   assert.equal(row.r,id)
   assert.equal(digest,sha)
   verified[i]={id:row.r,sha:digest,bytes:Buffer.byteLength(row.body),ms:performance.now()-t}
  }
 })
 assert.equal(verified.length,report.persisted)
 report.verifiedBytes=verified.slice(0,samples.length).reduce((n,r)=>n+r.bytes,0)
 assert.equal(report.verifiedBytes,500000000)
 report.replay=stats(verified.map(r=>r.ms))
 console.log('Verified all records',verified.length,report.replay)
 report.readAfterRestart=saved.length
 const firstQuery=query(samples[0])
 assert.equal((await client.call({...firstQuery,query:'冷链箱 榴莲质检'})).hits.length,0)
 assert.equal((await client.call(firstQuery)).hits[0].r,samples[0].record)
 await admin({op:'revoke',login,library:libs[0]})
 await assert.rejects(client.call({op:'read',record:samples[0].record}),{status:404})
 assert.equal((await client.call(firstQuery)).hits.length,0)
 assert.equal((await client.call(query(samples[50]))).hits[0].r,samples[50].record)
 report.revoked=true
 report.pass=report.initial.pass&&report.concurrent.pass&&report.windows.every(w=>w.pass)
}

const parallel=async fn=>{
 const results=await Promise.allSettled([0,1,2,3].map(fn))
 for(const r of results)if(r.status==='rejected')throw r.reason
}
let stage='start'
try{
 console.log(project,override)
 compose('up','-d','--no-build','--wait','--wait-timeout','160')
 report.image=docker('inspect','--format','{{.Image}}',compose('ps','-q','api'))
 assert.equal(report.image,docker('image','inspect','--format','{{.Id}}','pcre-runtime:2.0.0-beta.7'))
 report.limits=docker('inspect','--format','{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}',compose('ps','-q','postgres'))
 assert.equal(report.limits,'4000000000 4294967296')
 report.sync=sql("select current_setting('fsync'),current_setting('full_page_writes'),current_setting('synchronous_commit'),current_setting('wal_sync_method')")
 assert.equal(report.sync,'on|on|on|fdatasync')
 assert.equal(sql('select count(*) from original'),'0')
 const endpoint=compose('port','api','43872')
 assert.match(endpoint,/^127\.0\.0\.1:\d+$/)
 const address='http://'+endpoint
 const [identity,control]=['dsh','control'].map(k=>compose('exec','-T','api','node','docker/identity.mjs',k))
 const client=new Client(address,JSON.parse(identity).PCRE_KEY)
 const admin=async x=>{
  const res=await fetch(address+'/v2/control',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+control,'content-type':'application/json'},body:JSON.stringify(x)})
  assert.equal(res.status,200)
  return res.json()
 }
 stage='grant'
 const libs=[],login='v2_dsh'
 for(let i=0;i<125;i++){
  const {l}=await admin({op:'create',project:'plant'+Math.floor(i/5),topic:'batch'+i,harness:'dsh'})
  await admin({op:'grant',library:l,login,role:'editor',actions:['read','write','retrieve','inject','cross_reference']})
  libs.push(l)
 }
 stage='ingest'
 console.log('Ready',new Date())
 const start=performance.now()
 let cursor=0,stop=false
 await parallel(async()=>{
  try{
   while(cursor<6250&&!stop){
    const serial=cursor++,i=serial%125,j=Math.floor(serial/125),n=i*50+j,body=makeBody(i,j),digest=hash(body)
    assert.equal(Buffer.byteLength(body),80000)
    const t=performance.now()
    const {record}=await client.call({op:'save',library:libs[i],event:'entry'+j,source:'synthetic',body})
    assert.ok(record)
    report.samples[n]={i,j,digest,record,ms:performance.now()-t}
    if(serial%250===249){
     const bytes=Number(sql('select pg_database_size(current_database())'))
     console.log(serial+1,bytes,Math.round(performance.now()-start),new Date())
     assert.ok(bytes<10000000000&&performance.now()-start<2400000)
    }
   }
  }catch(e){stop=true;throw e}
 })
 report.ingestMs=performance.now()-start
 report.records=sql('select count(*),sum(octet_length(body)),(select count(*) from chunk) from original')
 assert.match(report.records,/^6250\|500000000\|\d+$/)
 console.log(report.records)
 stage='maintenance'
 report.ingestionEnd=new Date()
 // Only on this freshly created fixture. No workload queries until maintenance completes.
 const before=()=>JSON.parse(sql("SELECT json_build_object('auto',current_setting('autovacuum'),'fsync',current_setting('fsync'),'commit',current_setting('synchronous_commit'),'pages',current_setting('full_page_writes'),'wal',current_setting('wal_sync_method'),'rows',(SELECT json_agg(h ORDER BY relname) FROM (SELECT relname,n_ins_since_vacuum,last_autovacuum,last_vacuum,last_analyze FROM pg_stat_user_tables WHERE relname IN ('original','chunk')) h))"))
 const maint=report.maintenance={before:before(),start:new Date()}
 const t=performance.now()
 while(Number(sql("SELECT count(*) FROM pg_stat_progress_vacuum WHERE datname=current_database() AND relid IN ('original'::regclass,'chunk'::regclass)"))){
  assert.ok(performance.now()-t<600000)
  await wait(2000)
 }
 maint.waitMs=performance.now()-t
 const v=performance.now()
 assert.equal(sql('VACUUM (ANALYZE, PARALLEL 0) original, chunk'),'VACUUM')
 maint.vacuumMs=performance.now()-v
 const c=performance.now()
 assert.equal(sql('CHECKPOINT'),'CHECKPOINT')
 maint.checkpointMs=performance.now()-c
 maint.after=before()
 for(const stage of [maint.before,maint.after]){
  assert.equal(stage.rows.length,2)
  for(const k of ['auto','fsync','commit','pages'])assert.equal(stage[k],'on')
  assert.equal(stage.wal,'fdatasync')
 }
 assert.ok(maint.after.rows.every(h=>h.last_vacuum&&h.last_analyze))
 maint.ms=performance.now()-t
 console.log('Post-ingest maintenance ms',Math.round(maint.ms))
 await wait(30000)
 report.quietStart=new Date()
 stage='mixed'
 report.fixture=hash(report.samples.map(r=>r.digest).join(''))
 assert.equal(report.fixture,'9cc7542e0ebc305b12830083468b4f28d480050533e009ebeb87c7a8c978b11b')
 await probe({report,client,libs,sql,admin,login,compose})
 report.finalSync=sql("select current_setting('fsync'),current_setting('full_page_writes'),current_setting('synchronous_commit'),current_setting('wal_sync_method')")
 assert.equal(report.finalSync,report.sync)
 report.exit=Number(!report.pass)
}catch(e){
 report.failed={stage,status:e.status,code:e.code,line:e.stack?.split('\n').find(s=>s.includes('at ')&&s.includes('workload.mjs'))?.trim()}
 if(stage==='start')console.log(e.stderr?.slice(-500))
 console.log(report.failed)
}finally{
 report.finished=new Date()
 try{compose('down','-v','--timeout','25');report.cleaned=compose('ps','-aq')===''&&docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project)===''}catch{report.cleaned=false}
 write(dir+'/workload.json',JSON.stringify(report)+'\n',{flag:'wx'})
 console.log('workload',hash(read(dir+'/workload.json')),report.pass,report.cleaned,report.persisted,report.readAfterRestart,report.revoked)
 process.exitCode=report.cleaned?report.exit:1
}
