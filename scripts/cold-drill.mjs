// Disposable synthetic test only. Run with the beta.7 compose file and a preloaded release image.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from 'pcre-runtime/sdk'
import { coldStorage } from '../examples/cold-storage.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
const config = resolve(process.argv[2])
assert.equal(sha(await readFile(config)), '1fe4a6d3401fbebd160ae4786bd9a93786943271efceb1ae46789e0669f555b8')
const project = 'pcre-cold-' + randomBytes(10).toString('hex')
const docker = (...args) => execFileSync('docker',args,{ windowsHide:true, timeout:240000,
  encoding:'utf8', stdio:['ignore','pipe','pipe'], env:{ ...process.env, PCRE_HOST_PORT:'0' } }).trim()
const compose = (...args) => docker('compose','-p',project,'-f',config,...args)
const volumes = () => docker('volume','ls','-q','--filter','label=com.docker.compose.project='+project)
assert.equal(compose('ps','-aq'),'')
assert.equal(volumes(),'')
const image = docker('image','inspect','--format','{{.Id}}','pcre-runtime:2.0.0-beta.7')
assert.ok(['sha256:8abe1606e8c6abc12eff774be4079399abeee1dbcb4ff039640a77b9432318e4',
  'sha256:633ae2fb20e9d9cad8fb6d40e106bb7efe99e014b185e6d791218075d7f53e12'].includes(image))

function start() {
  compose('up','-d','--no-build','--wait','--wait-timeout','180')
  const endpoint = compose('port','api','43872')
  assert.match(endpoint,/^127\.0\.0\.1:\d+$/)
  const url = 'http://' + endpoint
  const identity = name => compose('exec','-T','api','node','docker/identity.mjs',name)
  const client = name => new Client(url, JSON.parse(identity(name)).PCRE_KEY)
  const control = identity('control')
  const admin = async data => {
    const res = await fetch(url+'/v2/control',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+control,'content-type':'application/json'}, body:JSON.stringify(data)})
    assert.equal(res.status,200)
    return res.json()
  }
  return { admin, actor:client('dsh'), other:client('codex') }
}

const temp = await mkdtemp(join(tmpdir(),'pcre-drill-'))
const dir = () => mkdtemp(join(temp,'store-'))
const result = { project, image, adapter:sha(await readFile(new URL('../examples/cold-storage.mjs',import.meta.url))),
  driver:sha(await readFile(new URL(import.meta.url))), started:new Date(), verified:[] }
try {
  const {admin,actor} = start()
  const {l:library} = await admin({op:'create',project,topic:'data',harness:'dsh'})
  const grant = {op:'grant',login:'v2_dsh',library,role:'editor',actions:['read','write','retrieve','inject','cross_reference']}
  await admin(grant)
  const directory = await dir(), backup = await dir(), recovery = await dir()
  const binding = {directory,project,task:'evidence',library,key:randomBytes(32)}
  const source = await coldStorage(actor,binding)
  const saved = []
  for (const [kind,length] of [['attachment',8388608],['tool-result',16777216]]) {
    const data = {kind,event:'sample',bytes:randomBytes(length)}
    const handle = await source.save(data)
    const metadata = await actor.call({op:'read',project,task:binding.task,record:handle.record})
    const info = JSON.parse(metadata.body)
    assert.equal(info.kind,kind)
    assert.equal(info.hash,sha(data.bytes))
    assert.equal(info.length,length)
    assert.ok(Buffer.byteLength(metadata.body)<256)
    await source.copyTo(handle,backup)
    saved.push({handle,kind,length,hash:info.hash,descriptorBytes:Buffer.byteLength(metadata.body)})
  }
  const files = await readdir(directory)
  assert.equal(files.length,2)
  const first = join(directory,files[0])
  const bytes = await readFile(first)
  bytes[0] ^= 1
  await writeFile(first,bytes)
  const failed = await Promise.allSettled(saved.map(r=>source.read(r.handle)))
  assert.equal(failed.filter(r=>r.status==='rejected').length,1)
  result.corruptRejected = true
  compose('stop','--timeout','60','api','postgres')
  assert.equal(compose('ps','-q'),'')
  const after = start()
  const bind = (client, dir, extra={}) => coldStorage(client,{ ...binding,directory:dir,...extra })
  const copy = await bind(after.actor,backup)
  const target = await bind(after.actor,recovery)
  for (const item of saved) {
    const {handle,hash,length,kind,descriptorBytes} = item
    await copy.copyTo(handle,recovery)
    const data = await target.read(handle)
    assert.equal(data.length,length)
    assert.equal(sha(data),hash)
    for (const denied of [await bind(after.other,recovery),await bind(after.actor,recovery,{task:'another'})])
      await assert.rejects(denied.read(handle),{status:404})
    result.verified.push({kind,length,hash,descriptorBytes,record:handle.record})
  }
  result.restored = true
  await after.admin({op:'revoke',login:grant.login,library})
  for (const {handle} of saved) {
    await assert.rejects(target.read(handle),{status:404})
    await assert.rejects(copy.copyTo(handle,recovery),{status:404})
  }
  result.revoked = true
  await after.admin(grant)
  for (const {handle,hash} of saved) assert.equal(sha(await target.read(handle)),hash)
  result.regranted = true
} finally {
  try {
    compose('down','-v','--timeout','30')
    assert.equal(compose('ps','-aq'),'')
    assert.equal(volumes(),'')
  } finally {
    await rm(temp,{recursive:true,force:true})
  }
}
console.log(JSON.stringify({...result,cleaned:true,finished:new Date()}))
