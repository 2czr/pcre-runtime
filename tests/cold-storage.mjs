import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, writeFile, rm, chmod, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coldStorage } from '../examples/cold-storage.mjs'

const hash = data => createHash('sha256').update(data).digest('hex')
async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(),'pcre-cold-test-'))
  t.after(async()=>{ await rm(temp,{ recursive:true, force:true }) })
  const dir = async()=>mkdtemp(join(temp,'data-'))
  const scope = { directory:await dir(), project:'local', task:'t1', library:'lib1', key:randomBytes(32) }
  const rows = new Map()
  const events = new Map()
  const calls = []
  const client = { async call(x) {
    calls.push(x)
    if (x.project !== 'local' || x.task !== 't1') throw Error('scope')
    if (x.op === 'archive') {
      assert.equal(x.role,'tool')
      const r = events.get(x.event) ?? 'record-'+events.size
      if (rows.has(r) && rows.get(r).body !== x.body) throw Error('event conflict')
      events.set(x.event,r)
      const row = { r, l:x.library, s:'s', v:'version-1', origin:'pcre-archive/tool/t1',
        digest:hash(x.body), body:x.body }
      rows.set(r,row)
      return { verified:true, record:r, source:row.s, version:row.v, digest:row.digest }
    }
    assert.equal(x.op,'read')
    return rows.get(x.record)
  }}
  const open = extra => coldStorage(client,{ ...scope, ...extra })
  const store = await open()
  const data = { kind:'attachment', event:'text', bytes:Buffer.from('host-only sample content') }
  const file = async(directory=scope.directory)=>{
    const names = await readdir(directory)
    assert.equal(names.length,1)
    assert.match(names[0],/^[a-f0-9]{64}\.blob$/)
    return join(directory,names[0])
  }
  return { scope, store, data, file, rows, calls, client, open, dir }
}

test('only metadata enters PCRE and a backup can restore the exact bytes',async t=>{
  const f = await fixture(t)
  const handle = await f.store.save(f.data)
  assert.ok(!JSON.stringify(f.calls).includes(f.data.bytes.toString()))
  const disk = await readFile(await f.file())
  assert.equal(disk.length,f.data.bytes.length+28)
  assert.ok(!disk.includes(f.data.bytes))
  const directory = await f.dir()
  await f.store.copyTo(handle,directory)
  assert.deepEqual(await readFile(await f.file(directory)),disk)
  const recovered = await f.open({directory})
  assert.deepEqual(await recovered.read(handle),f.data.bytes)
  assert.deepEqual(await f.store.read(JSON.parse(JSON.stringify(handle))),f.data.bytes)
})

test('concurrent replay, empty input, binary tool output and event conflicts',async t=>{
  const f = await fixture(t)
  const [h,a] = await Promise.all([f.store.save(f.data),f.store.save(f.data)])
  assert.deepEqual(h,a)
  await f.file()
  await assert.rejects(f.store.save({...f.data,bytes:Buffer.alloc(0)}),/event conflict/)
  for (const bytes of [Buffer.alloc(0), randomBytes(1024*1024)]) {
    const receipt = await f.store.save({event:'data-'+bytes.length,kind:'tool-result',bytes})
    assert.deepEqual(await f.store.read(receipt),bytes)
  }
})

test('a replay repairs a missing object and never overwrites corrupt data',async t=>{
  const f = await fixture(t)
  const h = await f.store.save(f.data)
  const path = await f.file()
  await rm(path)
  await assert.rejects(f.store.read(h),{code:'ENOENT'})
  assert.deepEqual(await f.store.save(f.data),h)
  const bad = await readFile(path)
  bad[bad.length-1] ^= 1
  await writeFile(path,bad)
  await assert.rejects(f.store.read(h))
  await assert.rejects(f.store.save(f.data))
  const dir = await f.dir()
  await assert.rejects(f.store.copyTo(h,dir))
  assert.deepEqual(await readdir(dir),[])
  assert.deepEqual(await readFile(path),bad)
  await writeFile(path,bad.subarray(1))
  await assert.rejects(f.store.read(h),/length/)
})

test('wrong project, library, key, task, receipt and origin cannot restore',async t=>{
  const f = await fixture(t)
  const h = await f.store.save(f.data)
  for (const option of [{library:'other'},{task:'t2'},{project:'other'},{key:randomBytes(32)}])
    await assert.rejects((await f.open(option)).read(h))
  for (const field of ['record','version','source','digest'])
    await assert.rejects(f.store.read({...h,[field]:hash('different')}))
  f.rows.get(h.record).origin='pcre-archive/user/t1'
  await assert.rejects(f.store.read(h),/stale/)
})

test('authorization is checked again before returning bytes or writing a backup',async t=>{
  const f = await fixture(t)
  const h = await f.store.save(f.data)
  const dir = await f.dir()
  const call = f.client.call
  let n=0
  f.client.call = x=>{ if(++n%2===0)throw Error('revoked'); return call(x) }
  await assert.rejects(f.store.read(h),/revoked/)
  await assert.rejects(f.store.copyTo(h,dir),/revoked/)
  assert.deepEqual(await readdir(dir),[])
})

test('reject invalid data, event, directory or key before any archive call',async t=>{
  const f = await fixture(t)
  for(const option of [{directory:'../relative'},{key:Buffer.alloc(8)},{task:'../unsafe'}])
    await assert.rejects(f.open(option))
  for(const option of [{kind:'unknown'},{event:'../bad'},{bytes:'raw'},{bytes:Buffer.alloc(64*1024*1024+1)}])
    await assert.rejects(f.store.save({...f.data,...option}))
  assert.equal(f.calls.length,0)
})

test('reject shared folders and symlinks', { skip:process.platform==='win32' },async t=>{
  const f = await fixture(t)
  const directory = await f.dir()
  await chmod(directory,0o755)
  await assert.rejects(f.open({directory}),/owner-only/)
  const link = join(directory,'link')
  await symlink(f.scope.directory,link)
  await assert.rejects(f.open({directory:link}),/private/)
  const h = await f.store.save(f.data)
  const old = await f.file()
  const other = join(directory,'other')
  await writeFile(other,await readFile(old))
  await rm(old)
  await symlink(other,old)
  await assert.rejects(f.store.read(h),/invalid object/)
})
