'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { spawnSync } = require('node:child_process')
const io = require('../hooks/lib/hook-io.js')
const compose = require('../hooks/lib/compose.js')

const HOOKS = path.join(__dirname, '..', 'hooks')
const ENTRY_HOOKS = fs.readdirSync(HOOKS).filter(f => f.endsWith('.js'))

function fakeStdin() {
  const stdin = new EventEmitter()
  stdin.encoding = null
  stdin.setEncoding = enc => { stdin.encoding = enc }
  return stdin
}

function drive(decide, chunks) {
  const stdin = fakeStdin()
  const written = []
  const exits = []
  io.runHook(decide, { stdin, stdout: { write: s => written.push(s) }, exit: code => exits.push(code) })
  for (const c of chunks) stdin.emit('data', c)
  stdin.emit('end')
  return { stdin, written, exits }
}

test('respond returns the JSON of an object decision', () => {
  assert.strictEqual(io.respond('{"a":1}', input => ({ got: input.a })), '{"got":1}')
})

test('respond returns nothing for a null, false or undefined decision', () => {
  for (const out of [null, false, undefined]) assert.strictEqual(io.respond('{}', () => out), '')
})

test('respond returns nothing for empty or malformed stdin and never calls decide', () => {
  let called = 0
  for (const raw of ['', 'not json', '{"a":']) assert.strictEqual(io.respond(raw, () => { called++; return { x: 1 } }), '')
  assert.strictEqual(called, 0)
})

test('respond returns nothing when decide throws', () => {
  assert.strictEqual(io.respond('{}', () => { throw new Error('boom') }), '')
})

test('runHook joins chunks, writes the decision and exits 0', () => {
  const { stdin, written, exits } = drive(input => ({ name: input.name }), ['{"name":"é', 'tè"}'])
  assert.strictEqual(stdin.encoding, 'utf8')
  assert.deepStrictEqual(written, ['{"name":"étè"}'])
  assert.deepStrictEqual(exits, [0])
})

test('runHook writes nothing and still exits 0 on bad input or no decision', () => {
  for (const [decide, chunks] of [[() => ({ x: 1 }), ['nope']], [() => null, ['{}']], [() => { throw new Error('x') }, ['{}']]]) {
    const { written, exits } = drive(decide, chunks)
    assert.deepStrictEqual(written, [])
    assert.deepStrictEqual(exits, [0])
  }
})

test('deny builds the PreToolUse deny envelope', () => {
  assert.deepStrictEqual(io.deny('because'), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'because' } })
})

test('writePrivate creates owner-only folders and files that readJson reads back', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-io-'))
  try {
    const file = path.join(tmp, 'a', 'b', 'state.json')
    assert.strictEqual(io.writePrivate(file, JSON.stringify({ ok: true })), true)
    assert.deepStrictEqual(io.readJson(file), { ok: true })
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600)
    assert.strictEqual(fs.statSync(path.dirname(file)).mode & 0o777, 0o700)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('writePrivate returns false when the folder cannot be created', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-io-'))
  try {
    const blocker = path.join(tmp, 'file')
    fs.writeFileSync(blocker, '')
    assert.strictEqual(io.writePrivate(path.join(blocker, 'x.json'), '{}'), false)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('readJson returns null for a missing or malformed file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-io-'))
  try {
    const bad = path.join(tmp, 'bad.json')
    fs.writeFileSync(bad, '{')
    assert.strictEqual(io.readJson(bad), null)
    assert.strictEqual(io.readJson(path.join(tmp, 'missing.json')), null)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('parseRemote reads SSH and HTTPS GitHub remotes', () => {
  const want = { owner: 'acme', repo: 'my.app' }
  for (const url of ['git@github.com:acme/my.app.git', 'https://github.com/acme/my.app', 'https://github.com/acme/my.app.git', 'https://github.com/acme/my.app/', '  ssh://git@github.com/acme/my.app.git\n']) {
    assert.deepStrictEqual(io.parseRemote(url), want, url)
  }
})

test('parseRemote rejects non-GitHub remotes, empty input and unsafe names', () => {
  for (const url of ['', null, undefined, 'git@gitlab.com:acme/app.git', 'https://github.com/acme/..', 'https://github.com/ac me/app', 'https://github.com/acme/' + 'a'.repeat(101)]) {
    assert.strictEqual(io.parseRemote(url), null, String(url))
  }
})

test('isComposeTool needs an MCP tool of the service whose operation composes and is not excluded', () => {
  const is = name => compose.isComposeTool(name, /mail/i, /(send|draft)/i, /(^|[_-])(list|get)([_-]|$)/i)
  assert.strictEqual(is('mcp__gmail__send_email'), true)
  assert.strictEqual(is('mcp__gmail__create_draft'), true)
  assert.strictEqual(is('mcp__gmail__list_drafts'), false)
  assert.strictEqual(is('mcp__slack__send_message'), false)
  assert.strictEqual(is('gmail__send_email'), false)
  assert.strictEqual(is('mcp__gmail__read_message'), false)
})

test('fields walks nested strings with their nearest key and skips the given keys', () => {
  const out = compose.fields({ to: 'x@y.z', body: 'hi', parts: [{ text: 'a' }, 'b'], meta: { id: '1', note: 'n', n: 3 } }, /^(to|id)$/)
  assert.deepStrictEqual(out, [{ key: 'body', value: 'hi' }, { key: 'text', value: 'a' }, { key: 'parts', value: 'b' }, { key: 'note', value: 'n' }])
  assert.deepStrictEqual(compose.fields('top', /x/), [{ key: '', value: 'top' }])
})

for (const file of ENTRY_HOOKS) {
  const source = fs.readFileSync(path.join(HOOKS, file), 'utf8')

  test(file + ' reads stdin only through runHook', () => {
    assert.doesNotMatch(source, /process\.stdin/)
    assert.match(source, /require\('\.\/lib\/hook-io\.js'\)/)
    assert.match(source, /if \(require\.main === module\) \{[\s\S]*runHook\(/)
  })

  test(file + ' builds no PreToolUse deny envelope of its own', () => {
    assert.doesNotMatch(source, /permissionDecision:\s*'deny'/)
  })

  test(file + ' stays silent and exits 0 on malformed stdin', () => {
    const run = spawnSync(process.execPath, [path.join(HOOKS, file)], { input: 'not json', timeout: 10000 })
    assert.strictEqual(run.status, 0, String(run.stderr))
    assert.strictEqual(run.stdout.length, 0)
  })
}

const SHARED = {
  readJson: /function readJson\(/,
  writePrivate: /function writePrivate\(/,
  parseRemote: /function parseRemote\(/,
  isComposeTool: /name\.split\('__'\)\.pop\(\)/,
  fields: /function fields\(value/,
  stripHeredocs: /function stripHeredocs\(|function scan\(command/,
  withoutCodeBlocks: /function withoutCodeBlocks\(/,
  urlKey: /function urlKey\(/,
}

for (const [name, copy] of Object.entries(SHARED)) {
  test('no hook redefines the shared ' + name + ' helper', () => {
    const copies = ENTRY_HOOKS.filter(f => copy.test(fs.readFileSync(path.join(HOOKS, f), 'utf8')))
    assert.deepStrictEqual(copies, [])
  })
}
