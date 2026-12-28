import test from 'node:test'
import assert from 'node:assert/strict'
import {DerivedCache} from '../modules/core/dist/cache.js'
const plan=(key,n=3)=>({key,stamp:'current-stamp',candidates:1280,
 matches:Array.from({length:n},(_,i)=>['r'+i,{c:'c'+i,score:1,channels:['attribute']}])})

test('field locator plans are isolated by login, detached from callers and bounded',()=>{
 const a=new DerivedCache(),b=new DerivedCache()
 const next=plan('a')
 a.rememberFields(next)
 next.matches[0][1].channels.push('other')
 assert.deepEqual(a.lookupFields('a').matches,plan('a').matches)
 assert.equal(b.lookupFields('a'),undefined)
 for(const key of ['b','c','d','e'])a.rememberFields(plan(key))
 assert.equal(a.lookupFields('a'),undefined)
 for(const key of ['b','c','d','e'])assert.ok(a.lookupFields(key))
 assert.equal(a.lookupRanking('b'),undefined)
})
test('field lookups ignore missing, unverified and oversized entries',()=>{
 const a=new DerivedCache()
 for(const value of [plan('test',0),plan('test',43),{...plan('test'),stamp:''}]){
  a.rememberFields(plan('test'))
  a.rememberFields(value)
  assert.equal(a.lookupFields('test'),undefined)
 }
})
test('expired field locations cannot survive a subsequent access',t=>{
 let now=1700000000000
 t.mock.method(Date,'now',()=>now)
 const a=new DerivedCache()
 a.rememberFields(plan('prior'))
 now+=29999
 assert.ok(a.lookupFields('prior'))
 a.rememberFields(plan('next'))
 now++
 assert.equal(a.lookupFields('prior'),undefined)
 assert.ok(a.lookupFields('next'))
})
