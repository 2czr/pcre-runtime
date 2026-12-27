import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {Client,local,verifiedCount,orderCount} from 'pcre-runtime'
import * as sdk from 'pcre-runtime/sdk'
import {gateway} from 'pcre-runtime/http'
test('locked production dependencies and published entry points',async()=>{
 const lock=JSON.parse(read('package-lock.runtime.json'))
 const pkg=JSON.parse(read('package.json'))
 assert.equal(lock.version,pkg.version)
 assert.deepEqual(lock.packages[''].dependencies,pkg.dependencies)
 for(const [path,p] of Object.entries(lock.packages)){
  if(!path)continue
  assert.match(p.resolved,/^https:\/\/registry\.npmjs\.org\//)
  assert.ok(p.integrity)
 }
 for(const file of Object.values(pkg.bin))assert.ok(read(file,'utf8').startsWith('#!/usr/bin/env node'))
 assert.equal(local,sdk.local)
 assert.equal(verifiedCount,sdk.verifiedCount)
 assert.equal(orderCount,sdk.orderCount)
 assert.throws(()=>new Client('https://example.com','key'))
})
test('health endpoint and authentication boundary',async()=>{
 const app=gateway(new Map())
 try {
  const health=await app.inject({method:'GET',url:'/health'})
  assert.deepEqual(health.json(),{ok:true})
  const denied=await app.inject({method:'POST',url:'/v2/execute',payload:{op:'libraries',project:'local'}})
  assert.equal(denied.statusCode,401)
 } finally {await app.close()}
})
