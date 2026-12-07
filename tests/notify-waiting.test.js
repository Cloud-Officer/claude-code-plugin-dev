'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { run, notification, command } = require('../hooks/notify-waiting.js')

const calls = []
const opts = (extra = {}) => ({ env: {}, platform: 'darwin', has: () => false, spawn: (...a) => calls.push(a), ...extra })

test('notifies with osascript when a permission or idle prompt waits', () => {
  calls.length = 0
  const [bin, args] = run({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input', cwd: '/x/compliance' }, opts())
  assert.strictEqual(bin, 'osascript')
  assert.strictEqual(args[2], 'Claude Code is waiting (compliance)')
  assert.strictEqual(args[3], 'Claude is waiting for your input')
  assert.strictEqual(calls.length, 1)
})

test('prefers terminal-notifier when installed', () => {
  const [bin, args] = run({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, opts({ has: b => b === 'terminal-notifier' }))
  assert.strictEqual(bin, 'terminal-notifier')
  assert.deepStrictEqual(args.slice(0, 4), ['-title', 'Claude Code is waiting', '-message', 'Claude needs your permission to use Bash'])
})

test('notifies when AskUserQuestion opens, with the first question', () => {
  const note = notification({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Migrate old rows?' }] } })
  assert.deepStrictEqual(note, { title: 'Claude has a question', message: 'Migrate old rows?' })
  assert.strictEqual(notification({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }), null)
})

test('passes text as arguments, never inside the AppleScript', () => {
  const [, args] = command({ title: 't', message: '" & do shell script "rm -rf ~" & "' }, () => false)
  assert.doesNotMatch(args[1], /rm -rf/)
  assert.strictEqual(args[3], '" & do shell script "rm -rf ~" & "')
  assert.strictEqual(notification({ message: 'a\nb\u0007c' }).message, 'a b c')
})

test('stays quiet off macOS, when turned off, and on auth_success', () => {
  calls.length = 0
  assert.strictEqual(run({ message: 'x' }, opts({ platform: 'linux' })), null)
  assert.strictEqual(run({ message: 'x' }, opts({ env: { CO_DEV_NOTIFY: 'off' } })), null)
  assert.strictEqual(run({ notification_type: 'auth_success' }, opts()), null)
  assert.strictEqual(calls.length, 0)
})
