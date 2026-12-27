import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const compose = readFileSync(new URL('../compose.yaml', import.meta.url), 'utf8').replaceAll('\r\n','\n')
const script = compose.split('  api:\n')[1].split('      - |\n')[1].split('    depends_on:')[0]
const entry = './modules/http/dist/server.js?startup='
assert.ok(script.includes(entry))

function run(code, timeout = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'pcre-wait-'))
  const file = join(cwd, 'fixture.mjs')
  try {
    writeFileSync(file, [
      'const i = Number(new URL(import.meta.url).searchParams.get("startup"))',
      'console.log(i)',
      'if (i < 2) throw Object.assign(new Error(' + JSON.stringify(code == null ? 'Connection terminated due to connection timeout' : 'fixture') + '), {code:' + JSON.stringify(code) + '})'
    ].join('\n'), {flag:'wx'})
    const clock = timeout
      ? 'let time=0; Object.defineProperty(globalThis,"performance",{value:{now:()=>time+=91000}});\n'
      : ''
    const res = spawnSync(process.execPath, ['--input-type=module','-e',
      clock + script.replace(entry, './fixture.mjs?startup=')], {
      cwd, encoding:'utf8', timeout:10000, windowsHide:true
    })
    assert.ifError(res.error)
    return res
  } finally {
    unlinkSync(file)
    rmdirSync(cwd)
  }
}

test('retry a starting database and load a fresh entry for each attempt', () => {
  const r = run('57P03')
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.stdout.trim().split(/\s+/), ['0','1','2'])
  assert.equal(r.stderr.match(/Waiting for PostgreSQL/g)?.length, 1)
})

test('retry a pg-pool timeout with no error code', () => {
  const r = run(null)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /Waiting for PostgreSQL PG_CONNECT_TIMEOUT/)
  assert.deepEqual(r.stdout.trim().split(/\s+/), ['0','1','2'])
})

for (const [code, timeout] of [['28P01',false],['ECONNREFUSED',true]]) {
  test('propagate ' + code + (timeout ? ' at the deadline' : ' immediately'), () => {
    const r = run(code, timeout)
    assert.equal(r.status, 1)
    assert.equal(r.stdout.trim(), '0')
    assert.ok(r.stderr.includes(code))
    assert.doesNotMatch(r.stderr, /Waiting for PostgreSQL/)
  })
}
