'use strict'

const { test, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { decide, budgetFor, exitCode, isWorkIssue } = require('../hooks/work-budget.js')

const MIN = 60000
let dir
let repo
let now
let hasBase

const realGit = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const git = (cwd, args) => {
  const command = args.join(' ')
  if (command === 'merge-base HEAD origin/HEAD') {
    if (!hasBase) throw new Error('no base')
    return 'base'
  }
  if (cwd === repo && (command === 'rev-parse HEAD' || command.startsWith('diff '))) return ''
  return realGit(cwd, args)
}
const deps = (env = {}) => ({ env, now, stateDir: path.join(dir, 'state'), git })
const send = (event, extra = {}, env) => decide({ hook_event_name: event, session_id: 's1', cwd: repo, ...extra }, deps(env))
const text = out => out?.hookSpecificOutput?.additionalContext ?? null
const start = () => send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'co-dev:work-issue' } })
const bash = (command, extra = {}) => text(send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: 'rc=0' }, ...extra }))
const edit = (extra = {}) => text(send('PostToolUse', { tool_name: 'Edit', tool_input: {}, ...extra }))
const stateFiles = () => fs.existsSync(path.join(dir, 'state')) ? fs.readdirSync(path.join(dir, 'state')).sort() : []

beforeEach(() => {
  now = 1_000_000_000_000
  hasBase = false
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-budget-'))
  repo = path.join(dir, 'repo')
  fs.mkdirSync(repo)
  realGit(repo, ['init', '-q'])
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

test('does nothing outside work-issue', () => {
  now += 600 * MIN
  assert.strictEqual(bash('npm test'), null)
  send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'co-dev:create-issue' } })
  assert.deepStrictEqual(stateFiles(), [])
})

test('recognises the skill name only', () => {
  for (const n of ['work-issue', 'co-dev:work-issue', '/work-issue']) assert.ok(isWorkIssue(n))
  for (const n of ['rework-issue', 'work-issues', '', undefined]) assert.ok(!isWorkIssue(n))
})

test('warns once, then stops once', () => {
  start()
  now += 19 * MIN
  assert.strictEqual(edit(), null)
  now += MIN
  assert.match(edit(), /Time warning: 20 min.*small change \(2 edits\).*limit is 40 min/)
  assert.strictEqual(edit(), null)
  now += 20 * MIN
  assert.match(edit(), /Time budget reached.*Never waive the tests gate/)
  assert.strictEqual(edit(), null)
})

test('starts from a typed slash command too', () => {
  send('UserPromptExpansion', { command_name: 'co-dev:work-issue' })
  now += 21 * MIN
  assert.match(edit(), /Time warning/)
})

test('budgets grow with the change and for mobile projects', () => {
  const at = (edits, mobile, changed) => budgetFor({ edits, mobile, changed })
  assert.deepStrictEqual([at(5).name, at(6).name, at(20).name, at(21).name, at(0, false, 30).name], ['small', 'medium', 'medium', 'large', 'large'])
  assert.deepStrictEqual([at(0, true).warn, at(0, true).stop], [30 * MIN, 60 * MIN])
  fs.writeFileSync(path.join(repo, 'gradlew'), '')
  start()
  now += 25 * MIN
  assert.strictEqual(edit(), null)
})

test('a visual proof run adds 10 minutes to the budget', () => {
  assert.deepStrictEqual([budgetFor({ edits: 0, proof: true }).warn, budgetFor({ edits: 0, proof: true }).stop], [30 * MIN, 50 * MIN])
  assert.strictEqual(budgetFor({ edits: 0, mobile: true, proof: true }).stop, 70 * MIN)
  start()
  bash('node "$CLAUDE_PLUGIN_ROOT/skills/work-issue/scripts/proof.js" config')
  now += 25 * MIN
  assert.strictEqual(edit(), null)
  now += 5 * MIN
  assert.match(edit(), /Time warning/)
})

test('reports the time spent in visual proof and device commands apart from tests', () => {
  start()
  bash('adb shell screencap -p > /tmp/a.png', { duration_ms: 3 * MIN })
  bash('node "$CLAUDE_PLUGIN_ROOT/skills/work-issue/scripts/proof.js" flow run guest-sign-up', { duration_ms: 2 * MIN })
  bash('xcrun simctl io booted screenshot a.png', { duration_ms: 1 * MIN })
  bash('echo adbx', { duration_ms: 9 * MIN })
  now += 35 * MIN
  assert.match(edit(), /Time warning: 35 min spent, 0 of them in test, lint or build commands and 6 in visual proof commands/)
})

test('leaves proof time out of the facts when there was none', () => {
  start()
  now += 21 * MIN
  assert.doesNotMatch(edit(), /visual proof/)
})

test('excludes time waiting for the user', () => {
  start()
  send('Stop', { background_tasks: [] })
  now += 60 * MIN
  send('UserPromptSubmit')
  assert.strictEqual(edit(), null)
  send('PreToolUse', { tool_name: 'AskUserQuestion' })
  now += 60 * MIN
  send('PostToolUse', { tool_name: 'AskUserQuestion' })
  now += 19 * MIN
  assert.strictEqual(edit(), null)
  now += MIN
  assert.match(edit(), /20 min/)
})

test('counts time spent waiting on a background run', () => {
  start()
  send('Stop', { background_tasks: [{ status: 'running' }] })
  now += 21 * MIN
  send('UserPromptSubmit')
  assert.match(edit(), /Time warning: 21 min/)
})

test('flags a repeat with no file change, once, and clears it after a change', () => {
  start()
  assert.strictEqual(bash('timeout -k 10 300 npm test > a 2>&1'), null)
  assert.match(bash('timeout -k 10 300 npm test | tail -3'), /`npm test` ran again and no file changed/)
  assert.strictEqual(bash('npm test'), null)
  fs.writeFileSync(path.join(repo, 'new.txt'), '1')
  assert.strictEqual(bash('npm test'), null)
  fs.writeFileSync(path.join(repo, 'new.txt'), '22')
  assert.strictEqual(bash('npm test'), null)
  assert.match(bash('npm test'), /No progress/)
})

test('sizes the change from the branch when files are edited by shell', () => {
  hasBase = true
  start()
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(repo, 'f' + i), '')
  bash('npm test')
  now += 20 * MIN
  assert.strictEqual(edit(), null)
  now += 5 * MIN
  assert.match(edit(), /medium change/)
})

test('follows a leading cd and tolerates a folder that is not a repository', () => {
  start()
  const other = path.join(dir, 'other')
  fs.mkdirSync(other)
  assert.strictEqual(bash('cd ' + other + ' && npm test'), null)
  assert.strictEqual(bash('cd ' + other + ' && npm test'), null)
  assert.strictEqual(bash('npm run lint'), null)
})

test('flags the third failure in a row and resets on success', () => {
  start()
  const attempt = (n, rc) => {
    fs.writeFileSync(path.join(repo, 'f.txt'), String(n).repeat(n + 1))
    return bash('npm test', { tool_response: { stdout: 'rc=' + rc } })
  }
  assert.strictEqual(attempt(1, 1), null)
  assert.strictEqual(attempt(2, 0), null)
  assert.strictEqual(attempt(3, 1), null)
  assert.strictEqual(attempt(4, 1), null)
  assert.match(attempt(5, 1), /failed 3 times in a row/)
  assert.strictEqual(attempt(6, 1), null)
})

test('reads the exit code from output, text responses and failure events', () => {
  assert.strictEqual(exitCode({ tool_response: { stdout: 'x\nrc=124 log=/t' } }), 124)
  assert.strictEqual(exitCode({ tool_response: 'rc=0' }), 0)
  assert.strictEqual(exitCode({ tool_response: { stdout: 'rc=0\nrc=2' } }), 2)
  assert.strictEqual(exitCode({ hook_event_name: 'PostToolUseFailure', error: 'Exit code 1' }), 1)
  assert.strictEqual(exitCode({}), 0)
})

test('reports a run killed at its limit', () => {
  start()
  assert.match(bash('npm test', { tool_response: { stdout: 'rc=137' } }), /hard time limit and was killed \(rc=137\)/)
})

test('flags verification that outweighs the work', () => {
  start()
  now += 6 * MIN
  assert.match(bash('npm test', { duration_ms: 5.5 * MIN }), /verification is taking most of the time/)
  assert.strictEqual(edit(), null)
})

test('background runs do not count as failures', () => {
  start()
  for (let i = 0; i < 3; i++) {
    fs.writeFileSync(path.join(repo, 'b.txt'), 'x'.repeat(i + 1))
    assert.strictEqual(bash('npm test', { tool_input: { command: 'npm test', run_in_background: true }, tool_response: { stdout: 'rc=1' } }), null)
  }
})

test('opening the pull request ends the clock', () => {
  for (const extra of [{ tool_name: 'Bash', tool_input: { command: 'PR_URL=$(gh pr create --base master)' } }, { tool_name: 'mcp__github__create_pull_request' }]) {
    start()
    send('PostToolUse', extra)
    assert.deepStrictEqual(stateFiles(), [])
  }
  start()
  bash("git commit -F - <<'EOF'\ngh pr create\nEOF")
  assert.strictEqual(stateFiles().length, 1)
})

test('a batch gives each agent its own clock and the main session none', () => {
  start()
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { script: "export const meta = {\n  name: 'work-issue-parallel'" } })
  edit({ agent_id: 'a1' })
  now += 10 * MIN
  edit({ agent_id: 'a2' })
  now += 11 * MIN
  assert.match(edit({ agent_id: 'a1' }), /Time warning: 21 min/)
  assert.strictEqual(edit({ agent_id: 'a2' }), null)
  assert.strictEqual(edit(), null)
  send('SessionEnd')
  assert.deepStrictEqual(stateFiles(), [])
})

test('a finished agent keeps its end time and stops being timed', () => {
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  edit({ agent_id: 'a1' })
  now += 6 * MIN
  send('SubagentStop', { agent_id: 'a1' })
  const ended = now
  now += 90 * MIN
  assert.strictEqual(edit({ agent_id: 'a1' }), null)
  send('SubagentStop', { agent_id: 'a1' })
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state', 's1.a1.json'), 'utf8'))
  assert.strictEqual(state.ended, ended)
  assert.strictEqual(state.edits, 1)
})

test('a lane agent restarts its clock at each new issue branch', () => {
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  edit({ agent_id: 'a1' })
  now += 19 * MIN
  edit({ agent_id: 'a1' })
  assert.strictEqual(bash('git checkout -b DEV-2 origin/master', { agent_id: 'a1' }), null)
  now += 5 * MIN
  assert.strictEqual(edit({ agent_id: 'a1' }), null)
  now += 15 * MIN
  assert.match(edit({ agent_id: 'a1' }), /Time warning: 20 min.*\(2 edits\)/)
  bash('git switch -c DEV-3 origin/master', { agent_id: 'a1' })
  bash('git checkout -b issue-4 origin/master')
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state', 's1.a1.json'), 'utf8'))
  assert.strictEqual(state.edits, 0)
})

test('a new batch drops the previous agents and opening its PRs ends the batch', () => {
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  edit({ agent_id: 'old' })
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  assert.deepStrictEqual(stateFiles(), ['s1.json'])
  edit({ agent_id: 'a1' })
  send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'gh pr create --base master' } })
  assert.deepStrictEqual(stateFiles(), [])
})

test('a single issue started after a batch drops the batch agents', () => {
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  edit({ agent_id: 'a1' })
  start()
  assert.deepStrictEqual(stateFiles(), ['s1.json'])
})

test('an agent clock includes its first command', () => {
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { name: 'work-issue-parallel' } })
  assert.match(edit({ agent_id: 'a1', duration_ms: 20 * MIN }), /Time warning: 20 min/)
})

test('helper agents of a single issue have no clock', () => {
  start()
  now += 60 * MIN
  assert.strictEqual(edit({ agent_id: 'explore' }), null)
})

test('a new issue restarts the clock and old state expires', () => {
  start()
  now += 39 * MIN
  start()
  now += 5 * MIN
  assert.strictEqual(edit(), null)
  now += 13 * 60 * MIN
  assert.strictEqual(edit(), null)
})

test('ignores unsafe ids, other workflows and the off switch', () => {
  send('PreToolUse', { session_id: '../x', tool_name: 'Skill', tool_input: { skill: 'work-issue' } })
  send('PreToolUse', { agent_id: '../x', tool_name: 'Skill', tool_input: { skill: 'work-issue' } })
  send('PreToolUse', { tool_name: 'Workflow', tool_input: { script: 'export const meta = {}' } })
  send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'work-issue' } }, { CO_DEV_WORK_BUDGET: 'off' })
  send('SessionEnd')
  assert.deepStrictEqual(stateFiles(), [])
})

test('hooks.json wires both hooks to every event they handle', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'hooks', 'hooks.json'), 'utf8'))
  const wired = (event, file, matcher) => (hooks[event] || []).some(h => (matcher === undefined || new RegExp('^(?:' + (h.matcher ?? '.*') + ')$').test(matcher)) && h.hooks.some(c => c.command.includes(file)))
  assert.ok(wired('PreToolUse', 'run-guard.js', 'Bash'))
  for (const tool of ['Skill', 'Workflow', 'AskUserQuestion']) assert.ok(wired('PreToolUse', 'work-budget.js', tool))
  for (const event of ['PostToolUse', 'PostToolUseFailure']) for (const tool of ['Bash', 'Edit', 'Write', 'mcp__plugin_co-dev_github__create_pull_request']) assert.ok(wired(event, 'work-budget.js', tool))
  assert.ok(wired('UserPromptExpansion', 'work-budget.js', 'co-dev:work-issue'))
  for (const event of ['UserPromptSubmit', 'Stop', 'SubagentStop', 'SessionEnd']) assert.ok(wired(event, 'work-budget.js'))
})

test('runs as a hook: silent and exit 0 on bad input', () => {
  const junk = spawnSync('node', [path.join(__dirname, '..', 'hooks', 'work-budget.js')], { input: 'not json' })
  assert.deepStrictEqual([junk.status, junk.stdout.toString()], [0, ''])
})
