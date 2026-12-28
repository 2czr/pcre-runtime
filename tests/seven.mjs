import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Core } from 'pcre-runtime/core'
import { policyBindings } from 'pcre-runtime/http'

const users = [{login:'v2_codex'},{login:'v2_dsh'}]
const pin = { record:'record_'+randomUUID(), digest:'1'.repeat(64) }
const strict = { project:'alpha', requireRules:true, rules:[pin] }
const row = { login:'v2_dsh', policies:[strict] }

test('operator policy is scoped to one account and leaves input objects untouched',()=>{
  const bound = policyBindings(users,[row])
  assert.equal(bound[0].prefixPolicies,undefined)
  assert.deepEqual(bound[1].prefixPolicies[0].rules,[pin])
  assert.equal(users[1].prefixPolicies,undefined)
  assert.notEqual(bound[1].prefixPolicies[0].rules[0],pin)
})
test('unknown, ambiguous, empty or conflicting bindings fail before startup',()=>{
  for(const input of [[],null,[row,row],[{...row,login:'unknown'}],[{...row,key:'ignored'}],
    [{...row,policies:[]}],[{...row,policies:[strict,strict]}],
    [{...row,policies:[{...strict,rules:[]}]}],[{...row,policies:[{...strict,unknown:true}]}]])
    assert.throws(()=>policyBindings(users,input),/Invalid PCRE policy/)
  assert.throws(()=>policyBindings([users[1],users[1]],[row]))
  assert.throws(()=>policyBindings([{...users[1],prefixPolicies:[strict]}],[row]))
})
test('legacy context cannot omit a required rule, other projects preserve the plain interface',async()=>{
  const pool={connect:async()=>{throw Error('entered routing')}}
  const core=new Core(pool,undefined,undefined,[strict])
  const input={op:'context',project:'alpha',task:'t',query:'test',current:'test',window:1024}
  await assert.rejects(core.execute(input),{status:400,message:'REQUIRED_DELIVERY'})
  await assert.rejects(core.execute({...input,task:undefined}),{status:400})
  await assert.rejects(core.execute({...input,project:'other'}),/entered routing/)
  await assert.rejects(core.execute({...input,delivery:{history:'none'}}),/entered routing/)
})
