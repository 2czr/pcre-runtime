import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const read = path => readFileSync(path,'utf8')
const version = JSON.parse(read('package.json')).version
const image = 'pcre-runtime:' + version
const digest = createHash('sha256').update(readFileSync('compose.yaml')).digest('hex')
const imageIds = s => [...new Set(s.match(/sha256:[a-f0-9]{64}/g))].sort()

test('installer and drills pin the current Compose file and the same two Docker identifiers',()=>{
  assert.ok(read('compose.yaml').includes('image: '+image+'\n'))
  const shell = read('installer/install.sh')
  const ids = imageIds(shell)
  assert.equal(ids.length,2)
  for(const file of ['installer/install.sh','installer/install.cmd','scripts/cold-drill.mjs']){
    const source=read(file)
    assert.ok(source.includes(image),file+' image name')
    assert.ok(source.includes(digest),file+' Compose checksum')
    assert.deepEqual(imageIds(source),ids,file+' Docker identifiers')
  }
  for(const file of ['scripts/assemble-installer.mjs','scripts/workload.mjs']){
    const source=read(file)
    assert.ok(source.includes(version),file+' version')
    assert.ok(source.includes(digest),file+' Compose checksum')
  }
})

test('Compose cleanup recognises only the active release project prefix',()=>{
  const prefix='pcre-b'+version.split('.').at(-1)+'-'
  for(const path of ['installer/install.cmd','installer/install.sh','scripts/check-installer.mjs','scripts/check-long-release.mjs']){
    const values=read(path).match(/pcre-b[0-9]+-/g)??[]
    assert.deepEqual([...new Set(values)],[prefix],path)
  }
})
