import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const entry = createRequire(import.meta.url).resolve('pcre-runtime/dsh')
const { historyBody } = await import(new URL('delivery.js', pathToFileURL(entry)))
const turn = (role, text) => ({ role, source: { kind: 'user' }, content: [{ type: 'text', text }] })

test('the fixed budget excludes only history eligible for projection', () => {
  for (const role of ['user','assistant']) {
    for (const text of ['x'.repeat(32768),'📦'.repeat(16384),' a '])
      assert.equal(historyBody(turn(role,text)), text)
    for (const text of ['x'.repeat(32769),'📦'.repeat(16385),' \t\n',''])
      assert.equal(historyBody(turn(role,text)), undefined)
  }
})

test('tool calls, multi-block turns and host messages cannot leave the fixed budget', () => {
  const msg = turn('assistant','status')
  assert.equal(historyBody({ ...msg, toolCalls: [{ id:'call' }] }), undefined)
  assert.equal(historyBody({ ...msg, content:[...msg.content,...msg.content] }), undefined)
  assert.equal(historyBody({ ...turn('user','environment'),source:{ kind:'plugin' } }),undefined)
  assert.equal(historyBody(turn('toolResult','payload')), undefined)
})
