'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { decide, asksInText, toolCallsThisTurn, MIN_TOOL_CALLS } = require('../hooks/ask-guard.js')

const prompt = text => JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
const toolUse = n => JSON.stringify({ type: 'assistant', message: { content: Array.from({ length: n }, (_, i) => ({ type: 'tool_use', id: 't' + i, name: 'Bash', input: {} })) } })
const toolResult = () => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: 'ok' }] } })
const meta = () => JSON.stringify({ type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'skill body' }] } })

function transcript(calls) {
  const lines = [prompt('old prompt'), toolUse(50), prompt('work on 376')]
  for (let i = 0; i < calls; i++) lines.push(toolUse(1), toolResult())
  lines.push(meta())
  return lines.join('\n') + '\n'
}

const reader = calls => () => transcript(calls)
const run = (message, calls = MIN_TOOL_CALLS, extra = {}, env = {}) =>
  decide({ hook_event_name: 'Stop', transcript_path: '/t.jsonl', last_assistant_message: message, ...extra }, env, reader(calls))

test('blocks a long turn that ends on a plain-text question', () => {
  const out = run('Implemented the parser.\n\nShould I also migrate the old rows, or leave them?')
  assert.strictEqual(out.decision, 'block')
  assert.match(out.reason, /AskUserQuestion/)
  assert.match(out.reason, /Assumptions \/ decisions to review/)
})

test('blocks waiting phrases with no question mark, in English and French', () => {
  assert.strictEqual(run('Tests pass. Waiting for your answer on the schema before I continue.').decision, 'block')
  assert.strictEqual(run('Two options are possible. Let me know which you prefer.').decision, 'block')
  assert.strictEqual(run('Deux approches possibles. Dis-moi laquelle tu préfères.').decision, 'block')
})

test('allows a turn that ends with a statement', () => {
  assert.strictEqual(run('PR #377 is open and CI is green.'), null)
  assert.strictEqual(run('Done. Why it failed: the cache key ignored the tenant.'), null)
})

test('ignores question marks inside code', () => {
  assert.strictEqual(run('Fixed the regex:\n```js\nconst re = /a?b?/\n```\nand `x ?? y` now defaults.'), null)
})

test('allows short conversational turns', () => {
  assert.strictEqual(run('Want me to file an issue for it?', MIN_TOOL_CALLS - 1), null)
  assert.strictEqual(run('Want me to file an issue for it?', 3, {}, { CO_DEV_ASK_GUARD_MIN_TOOLS: '2' }).decision, 'block')
})

test('never loops and can be turned off', () => {
  assert.strictEqual(run('Should I proceed?', 40, { stop_hook_active: true }), null)
  assert.strictEqual(run('Should I proceed?', 40, {}, { CO_DEV_ASK_GUARD: 'off' }), null)
})

test('allows the stop when the transcript is missing or unreadable', () => {
  assert.strictEqual(decide({ last_assistant_message: 'Should I proceed?' }, {}, reader(40)), null)
  assert.strictEqual(decide({ transcript_path: '/nope', last_assistant_message: 'Should I proceed?' }, {}, () => { throw new Error('ENOENT') }), null)
})

test('counts tool calls only since the last real user prompt', () => {
  assert.strictEqual(toolCallsThisTurn('/t', reader(12)), 12)
  assert.strictEqual(toolCallsThisTurn('/t', () => [prompt('x'), 'not json', toolUse(3)].join('\n')), 3)
})

test('asksInText reports what it matched', () => {
  assert.match(asksInText('All done.\nShall I open the PR?'), /open the PR\?/)
  assert.strictEqual(asksInText(''), null)
  assert.strictEqual(asksInText(undefined), null)
})

test('runs as a hook script', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-guard-'))
  const file = path.join(dir, 't.jsonl')
  fs.writeFileSync(file, transcript(20))
  const script = path.join(__dirname, '..', 'hooks', 'ask-guard.js')
  const env = { ...process.env, CO_DEV_ASK_GUARD: '', CO_DEV_ASK_GUARD_MIN_TOOLS: '' }

  const block = spawnSync('node', [script], { input: JSON.stringify({ transcript_path: file, last_assistant_message: 'Which approach do you prefer?' }), env })
  assert.strictEqual(block.status, 0)
  assert.strictEqual(JSON.parse(block.stdout).decision, 'block')

  const junk = spawnSync('node', [script], { input: 'not json' })
  assert.strictEqual(junk.status, 0)
  assert.strictEqual(String(junk.stdout), '')
  fs.rmSync(dir, { recursive: true })
})
