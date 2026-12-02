'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { decide, isComposeTool, withoutCode } = require('../hooks/slack-guard.js')

const SEND = 'mcp__plugin_slack_slack__slack_send_message'
const GOOD = 'PR #354 is merged, can you redeploy rc?\n• *Release:* 2.4\n• Notes: <https://x.io/notes|release notes>\n> quoted\n_italic_ ~gone~ <@U123>'
const run = (tool_input, tool_name = SEND, env = {}) => decide({ tool_name, tool_input }, env)
const reason = (...args) => run(...args)?.hookSpecificOutput?.permissionDecisionReason ?? ''

test('allows a clean chat message with Slack formatting', () => {
  assert.strictEqual(run({ channel_id: 'D123', message: GOOD }), null)
  assert.strictEqual(run({ channel_id: 'D123', message: 'Hey, what do you think of the new flow?' }), null)
})

test('denies a greeting to a person on the first line', () => {
  assert.match(reason({ message: 'Hi Yves,\nthe PR is merged.' }), /a greeting "Hi Yves,"/)
  assert.match(reason({ message: 'Hi Yves, the PR is merged.' }), /a greeting/)
  assert.match(reason({ message: '\nBonjour Marie,\nla PR est mergée.' }), /a greeting "Bonjour Marie,"/)
  assert.match(reason({ message: 'Salut Luc! tu peux regarder?' }), /a greeting/)
  assert.match(reason({ message: 'Hello\nquick one about the deploy' }), /a greeting "Hello"/)
})

test('allows a group greeting in a channel post and greeting words mid-sentence', () => {
  assert.strictEqual(run({ message: 'Hi team, 2.4 is out.' }), null)
  assert.strictEqual(run({ message: 'Bonjour à tous, la 2.4 est sortie.' }), null)
  assert.strictEqual(run({ message: 'Hi everyone! 2.4 is out.' }), null)
  assert.strictEqual(run({ message: 'Hey <!channel>, 2.4 is out.' }), null)
  assert.strictEqual(run({ message: 'Highlights of 2.4: faster sync.' }), null)
  assert.strictEqual(run({ message: 'The hello endpoint fails, can you look?' }), null)
})

test('denies a sign-off with a name', () => {
  assert.match(reason({ message: 'Can you redeploy rc?\n\nThanks,\nYves' }), /a sign-off "Thanks, Yves"/)
  assert.match(reason({ message: 'Peux-tu redéployer rc?\nMerci,\nYves Desgagné' }), /a sign-off/)
  assert.match(reason({ message: 'Can you redeploy rc?\nCheers, Yves' }), /a sign-off "Cheers, Yves"/)
})

test('allows a plain thanks with no name', () => {
  assert.strictEqual(run({ message: 'Can you redeploy rc? Thanks!' }), null)
  assert.strictEqual(run({ message: 'Can you redeploy rc?\nThanks!' }), null)
})

test('denies Markdown Slack does not render', () => {
  const text = reason({ message: '## Update\n**Done** see [here](https://x.io)\n| a | b |' })
  assert.match(text, /Markdown bold/)
  assert.match(text, /Markdown heading/)
  assert.match(text, /Markdown link/)
  assert.match(text, /Markdown table row/)
})

test('ignores everything inside inline code and code blocks', () => {
  const message = 'Run this:\n```\n# comment\nHi Yves,\n| a | b |\n**x** [t](https://x.io)\n```\nand `**y**` too'
  assert.strictEqual(run({ message }), null)
  assert.strictEqual(withoutCode('a `b` c'), 'a   c')
  assert.match(reason({ message: 'Run ```never closed\n**x**' }), /Markdown bold/)
})

test('checks text fields under any shape, skipping ids and channels', () => {
  assert.match(reason({ text: 'Hi Sam,\nship it' }, 'mcp__slack__slack_post_message'), /a greeting/)
  assert.match(reason({ payload: { content: '**x**' } }, 'mcp__claude_ai_Slack__slack_schedule_message'), /Markdown bold/)
  assert.strictEqual(run({ channel: '# general', thread_ts: '1.2', message: 'ok' }), null)
})

test('only checks Slack message compose tools, not canvases or reads', () => {
  assert.ok(isComposeTool('mcp__plugin_slack_slack__slack_send_message'))
  assert.ok(isComposeTool('mcp__claude_ai_Slack__slack_send_message_draft'))
  assert.ok(isComposeTool('mcp__slack-companya__slack_schedule_message'))
  assert.ok(isComposeTool('mcp__slack__slack_reply_to_thread'))
  assert.ok(!isComposeTool('mcp__plugin_slack_slack__slack_create_canvas'))
  assert.ok(!isComposeTool('mcp__plugin_slack_slack__slack_search_public'))
  assert.ok(!isComposeTool('mcp__plugin_slack_slack__slack_read_channel'))
  assert.ok(!isComposeTool('mcp__google-workspace__send_gmail_message'))
  assert.ok(!isComposeTool('Bash'))
  assert.strictEqual(run({ query: 'Hi Yves, **x**' }, 'mcp__plugin_slack_slack__slack_search_public'), null)
})

test('CO_DEV_SLACK_GUARD=off disables the guard', () => {
  assert.strictEqual(run({ message: 'Hi Yves,\n**x**' }, SEND, { CO_DEV_SLACK_GUARD: 'off' }), null)
})

test('runs as a hook: deny JSON on stdout, exit 0, silent on bad input', () => {
  const script = path.join(__dirname, '..', 'hooks', 'slack-guard.js')
  const deny = spawnSync('node', [script], { input: JSON.stringify({ tool_name: SEND, tool_input: { message: 'Hi Yves,\nok' } }), env: { ...process.env, CO_DEV_SLACK_GUARD: '' } })
  assert.strictEqual(deny.status, 0)
  assert.strictEqual(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny')

  const junk = spawnSync('node', [script], { input: 'not json' })
  assert.strictEqual(junk.status, 0)
  assert.strictEqual(junk.stdout.length, 0)
})
