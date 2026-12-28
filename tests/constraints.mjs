import test from 'node:test'
import assert from 'node:assert/strict'
import {attributes,qualifyAttributes} from '../modules/core/dist/attributes.js'

const query='青柏网关的连接超时是多少？'
const base='青柏网关的连接超时为750毫秒。'
const plain={r:'a',body:base}
const network={r:'b',body:base+'仅限内网使用。'}
const schedule={r:'c',body:'青柏网关的连接超时为0.75秒，禁止高峰切换。'}
function check(rows,extra='请保留限制。',limit=6,q=query){
 return qualifyAttributes(attributes(q+extra),rows,limit)
}
test('equal values retain both distinct restrictions regardless of ranking or query suffix',()=>{
 for(const list of [[plain,network,schedule],[network,schedule,plain],[schedule,plain,network]]){
  for(const suffix of ['','请保留限制。','附上条件。']){
   const result=check(list,suffix)
   assert.equal(result.kind,'attributes')
   assert.deepEqual(result.rows.map(r=>r.r).sort(),['b','c'])
  }
 }
})
test('equivalent amounts collapse only with no new constraints',()=>{
 assert.equal(check([plain,{r:'d',body:'青柏网关的连接超时为0.75秒。'}],'').rows.length,1)
 assert.equal(check([network,{...network,r:'copy'}]).rows.length,1)
 assert.equal(check([plain,network]).rows[0].r,'b')
 assert.equal(check([plain],'附上条件。').kind,'incomplete')
})
test('irrelevant limits and unrelated obligations do not satisfy an explicit requirement',()=>{
 assert.equal(check([{r:'cap',body:'青柏网关的连接上限为20。'}],undefined,6,'青柏网关的连接上限是多少？').kind,'incomplete')
 assert.equal(check([{...plain,body:base+'西川站的出口为甲区。禁止带货。'}]).kind,'incomplete')
})
test('incomplete constraints and conflicting values never pass as complete evidence',()=>{
 for(const result of [check([network,schedule],'',1),check([plain]),check([network,{r:'e',body:'青柏网关的连接超时为800毫秒。'}])]){
   assert.equal(result.rows.length,0)
   assert.deepEqual(result.missing,['青柏网关的连接超时'])
 }
})
test('conditional evidence keeps independent facts in a multi-field result',()=>{
 const retry={r:'retry',body:'青柏网关的重试次数为3次。'}
 const result=check([plain,retry,network,schedule],'',6,'青柏网关的连接超时和重试次数分别是多少？')
 assert.deepEqual(result.rows.map(r=>r.r).sort(),['b','c','retry'])
})
