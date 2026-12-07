'use strict'

const { test, before } = require('node:test')
const assert = require('node:assert')
const workBudget = require('../hooks/work-budget.js')

const MIN = 60000
const REPO = { repo: 'acme/app', jira: 'https://acme.atlassian.net' }
let links
let report
let budget
let runs

before(async () => {
  links = await import('../hooks/mods/links.mjs')
  report = await import('../hooks/mods/report.mjs')
  budget = await import('../hooks/mods/budget.mjs')
  runs = await import('../hooks/mods/runs.mjs')
})

test('githubRepo reads every github.com remote spelling and nothing else', () => {
  assert.strictEqual(links.githubRepo('git@github.com:acme/app.git'), 'acme/app')
  assert.strictEqual(links.githubRepo('https://github.com/acme/app'), 'acme/app')
  assert.strictEqual(links.githubRepo('https://x-token@github.com/acme/app.git/'), 'acme/app')
  assert.strictEqual(links.githubRepo('ssh://git@github.com/acme/app.js.git'), 'acme/app.js')
  assert.strictEqual(links.githubRepo('git@gitlab.com:acme/app.git'), null)
  assert.strictEqual(links.githubRepo('https://github.com.evil.io/acme/app'), null)
  assert.strictEqual(links.githubRepo(null), null)
  assert.strictEqual(links.githubRepo(''), null)
})

test('jiraBase keeps an https site and its path, and refuses anything else', () => {
  assert.strictEqual(links.jiraBase('https://acme.atlassian.net/'), 'https://acme.atlassian.net')
  assert.strictEqual(links.jiraBase('https://jira.acme.io/jira//'), 'https://jira.acme.io/jira')
  assert.strictEqual(links.jiraBase('http://acme.atlassian.net'), null)
  assert.strictEqual(links.jiraBase('https://user:pw@acme.atlassian.net'), null)
  assert.strictEqual(links.jiraBase('https://acme.atlassian.net/?q=1'), null)
  assert.strictEqual(links.jiraBase('not a url'), null)
  assert.strictEqual(links.jiraBase(undefined), null)
})

test('isJiraKey skips standards and encodings that look like keys', () => {
  assert.strictEqual(links.isJiraKey('DEV-1234'), true)
  assert.strictEqual(links.isJiraKey('P2-7'), true)
  for (const key of ['ISO-27001', 'UTF-8', 'SHA-256', 'CVE-2024', 'RFC-9110', 'X-1', 'dev-12']) assert.strictEqual(links.isJiraKey(key), false, key)
})

test('refUrl links issue numbers and Jira keys only when their host is known', () => {
  assert.strictEqual(links.refUrl('12', REPO), 'https://github.com/acme/app/issues/12')
  assert.strictEqual(links.refUrl('DEV-7', REPO), 'https://acme.atlassian.net/browse/DEV-7')
  assert.strictEqual(links.refUrl('12', { repo: null, jira: null }), null)
  assert.strictEqual(links.refUrl('DEV-7', { repo: 'acme/app', jira: null }), null)
  assert.strictEqual(links.refUrl('ISO-27001', REPO), null)
  assert.strictEqual(links.refUrl('batch-1', REPO), null)
})

test('linkify links bare references in prose', () => {
  assert.strictEqual(
    links.linkify('Fixed #12 and DEV-7; also acme/api#3.', REPO),
    'Fixed [#12](https://github.com/acme/app/issues/12) and [DEV-7](https://acme.atlassian.net/browse/DEV-7); also [acme/api#3](https://github.com/acme/api/issues/3).',
  )
})

test('linkify leaves code, links, other owners and look-alikes alone', () => {
  const untouched = [
    'Run `gh issue view #12` first',
    'See [DEV-7](https://example.com/x) and <https://github.com/acme/app/issues/1>',
    'other/repo#4 is not ours',
    'Encoding UTF-8, hash SHA-256, ISO-27001',
    'Colour &#123; and path a/#12 and v1.2-3',
    'issue-357 and abc#12 and DEV-7x',
    '![img](https://x/y.png)',
  ]
  for (const line of untouched) assert.strictEqual(links.linkify(line, REPO), line, line)
})

test('linkify skips fenced blocks until the matching fence closes', () => {
  const text = ['```bash', 'echo #12', '~~~', 'DEV-7', '```', 'then #12', '~~~~', '#1', '~~~~~', 'DEV-1'].join('\n')
  assert.strictEqual(
    links.linkify(text, REPO),
    ['```bash', 'echo #12', '~~~', 'DEV-7', '```', 'then [#12](https://github.com/acme/app/issues/12)', '~~~~', '#1', '~~~~~', '[DEV-1](https://acme.atlassian.net/browse/DEV-1)'].join('\n'),
  )
})

test('linkify shortens bare GitHub PR and issue URLs and keeps trailing punctuation outside', () => {
  assert.strictEqual(
    links.linkify('PR: https://github.com/acme/app/pull/40. Issue https://github.com/o/r/issues/2, docs https://github.com/acme/app/pull/40/files', { repo: null, jira: null }),
    'PR: [acme/app#40](https://github.com/acme/app/pull/40). Issue [o/r#2](https://github.com/o/r/issues/2), docs https://github.com/acme/app/pull/40/files',
  )
})

test('linkify without any known host returns the text unchanged', () => {
  const text = 'Fixed #12 and DEV-7 and acme/app#3'
  assert.strictEqual(links.linkify(text, { repo: null, jira: null }), text)
  assert.strictEqual(links.linkify('', REPO), '')
})

test('prUrls lists each pull request URL once', () => {
  assert.deepStrictEqual(links.prUrls('a https://github.com/acme/app/pull/40 b https://github.com/acme/app/pull/40 c https://github.com/acme/app/issues/1'), ['https://github.com/acme/app/pull/40'])
  assert.deepStrictEqual(links.prUrls(undefined), [])
})

test('findReport counts one finding per row of the first severity table', () => {
  const text = ['| Role | Evidence |', '| --- | --- |', '| x | y |', '', '| # | Sev | Finding |', '| :--- | --- | ---: |', '| 1 | **Critical** | a |', '| 2 | High | b |', '| 3 | 🟡 Medium | c |', '| 4 | n/a | d |', 'after', '| # | Sev |', '| --- | --- |', '| 9 | Low |'].join('\n')
  assert.deepStrictEqual(report.findReport(text), { critical: 1, high: 1, medium: 1, low: 0, info: 0 })
})

test('findReport sums a Count column, ignoring separators in the numbers', () => {
  const text = ['| Severity | Count | Verified saving |', '| -------- | ----- | --------------- |', '| 🔴 Critical | 2 | $10/mo |', '| 🟠 High | 1,200 | $5/mo |', '| ⚪ Info | — | — |'].join('\n')
  assert.deepStrictEqual(report.findReport(text), { critical: 2, high: 1200, medium: 0, low: 0, info: 0 })
})

test('findReport finds nothing without a severity table', () => {
  assert.strictEqual(report.findReport('no table'), null)
  assert.strictEqual(report.findReport('| Sev | x |\nnot a separator'), null)
  assert.strictEqual(report.findReport('| Sev | x |\n| --- | --- |\n| none | y |'), null)
  assert.strictEqual(report.findReport(undefined), null)
})

test('headline names the non-zero severities in order', () => {
  assert.strictEqual(report.headline({ critical: 1, high: 0, medium: 2, low: 0, info: 0 }), '3 findings: 1 Critical · 2 Medium')
  assert.strictEqual(report.headline({ critical: 0, high: 0, medium: 0, low: 0, info: 1 }), '1 finding: 1 Info')
  assert.strictEqual(report.headline({ critical: 0, high: 0, medium: 0, low: 0, info: 0 }), '0 findings')
})

test('the mod budget table matches hooks/work-budget.js on every size and platform', () => {
  for (const edits of [0, 1, 5, 6, 20, 21, 400]) {
    for (const mobile of [false, true]) {
      for (const changed of [undefined, 0, 25]) {
        for (const proof of [false, true]) {
          const state = { edits, changed, mobile, proof }
          assert.deepStrictEqual(budget.budgetFor(state), workBudget.budgetFor(state), JSON.stringify(state))
        }
      }
    }
  }
})

test('stateDir follows XDG_CACHE_HOME, then HOME', () => {
  assert.strictEqual(budget.stateDir({ XDG_CACHE_HOME: '/c', HOME: '/h' }), '/c/co-dev/work-budget')
  assert.strictEqual(budget.stateDir({ HOME: '/h' }), '/h/.cache/co-dev/work-budget')
  assert.strictEqual(budget.stateDir({}), null)
})

test('sessionFiles picks the session file and its agents, never another session or a temp file', () => {
  const names = ['s1.json', 's1.a1.json', 's1.a2.json.99.tmp', 's10.json', 's1.bad name.json', 'other.json']
  assert.deepStrictEqual(budget.sessionFiles('s1', names), { main: 's1.json', agents: ['s1.a1.json'] })
  assert.deepStrictEqual(budget.sessionFiles('s2', names), { main: null, agents: [] })
  assert.deepStrictEqual(budget.sessionFiles('../x', names), { main: null, agents: [] })
})

test('statusText reports elapsed time without the waits and the idle stretch', () => {
  const now = 50 * MIN
  const state = { started: 0, waited: 10 * MIN, idleSince: 45 * MIN, edits: 1, touched: now }
  assert.strictEqual(budget.elapsed(state, now), 35 * MIN)
  assert.strictEqual(budget.statusText(state, [], now), 'work-issue: 35 / 40 min (small change, 1 edit) · past the 20 min warning')
  assert.strictEqual(budget.statusText({ ...state, idleSince: null, waited: 0 }, [], now), 'work-issue: 50 / 40 min (small change, 1 edit) · budget reached')
  assert.strictEqual(budget.statusText({ started: 0, edits: 6, changed: 2, touched: now }, [], 10 * MIN), 'work-issue: 10 / 45 min (medium change, 6 edits)')
  assert.strictEqual(budget.statusText({ started: 0, edits: 0, mobile: true, touched: now }, [], 10 * MIN), 'work-issue: 10 / 60 min (small change, 0 edits)')
})

test('statusText clears for a missing, stale or unstarted state', () => {
  const now = 13 * 60 * MIN
  assert.strictEqual(budget.statusText(null, [], now), undefined)
  assert.strictEqual(budget.statusText({ started: 0, touched: 0 }, [], now), undefined)
  assert.strictEqual(budget.statusText({ touched: now }, [], now), undefined)
  assert.strictEqual(budget.statusText('x', [], now), undefined)
})

test('statusText for a batch names the agent closest to its limit', () => {
  const now = 30 * MIN
  const main = { batch: true, touched: now }
  const agents = [
    { started: 0, edits: 1, touched: now },
    { started: 0, edits: 30, touched: now },
    { started: 0, touched: now - 13 * 60 * MIN },
    null,
  ]
  assert.strictEqual(budget.statusText(main, agents, now), 'work-issue batch: 2 running, slowest 30 / 40 min (small change, 1 edit) · past the 20 min warning')
  assert.strictEqual(budget.statusText(main, [], now), 'work-issue batch: starting')
})

test('statusText stops the clock of a finished or silent agent', () => {
  const now = 104 * MIN
  const main = { batch: true, touched: now }
  const finished = { started: 0, edits: 4, ended: 6 * MIN, touched: 6 * MIN }
  const silent = { started: 0, edits: 2, touched: 9 * MIN }
  const running = { started: 100 * MIN, edits: 1, touched: now }
  assert.strictEqual(budget.elapsed(finished, now), 6 * MIN)
  assert.strictEqual(budget.elapsed(silent, now), 9 * MIN)
  assert.strictEqual(budget.elapsed({ ...finished, idleSince: 5 * MIN }, now), 5 * MIN)
  assert.strictEqual(budget.statusText(main, [finished, silent, running], now), 'work-issue batch: 1 running, 2 done, slowest 4 / 40 min (small change, 1 edit)')
  assert.strictEqual(budget.statusText(main, [finished, silent], now), 'work-issue batch: 2 done, longest 9 min')
  assert.strictEqual(budget.statusText({ started: 0, edits: 1, touched: 10 * MIN }, [], 50 * MIN), 'work-issue: 10 / 40 min (small change, 1 edit)')
})

test('workflowName reads the name argument or the script meta', () => {
  assert.strictEqual(runs.workflowName({ name: 'code-review-deep' }), 'code-review-deep')
  assert.strictEqual(runs.workflowName({ script: "export const meta = {\n  name: 'work-issue-parallel',\n  phases: [] }" }), 'work-issue-parallel')
  assert.strictEqual(runs.workflowName({ script: 'phase("x")' }), null)
  assert.strictEqual(runs.workflowName(undefined), null)
  assert.strictEqual(runs.isWatched('sprint-quick-wins-analyse'), true)
  assert.strictEqual(runs.isWatched('review-aws-cost'), false)
})

test('refOf reads the issue from an agent label', () => {
  assert.strictEqual(runs.refOf('impl:357'), '357')
  assert.strictEqual(runs.refOf('impl:#12'), '12')
  assert.strictEqual(runs.refOf('analyse:DEV-12'), 'DEV-12')
  assert.strictEqual(runs.refOf('analyse:batch-2'), null)
  assert.strictEqual(runs.refOf('analyze:security'), null)
  assert.strictEqual(runs.refOf(undefined), null)
})

test('describeCall names the tool and its target in one short line', () => {
  assert.strictEqual(runs.describeCall('Bash', { command: 'npm test\nmore' }), 'Bash: npm test')
  assert.strictEqual(runs.describeCall('Edit', { file_path: '/a/b/c.js' }), 'Edit: c.js')
  assert.strictEqual(runs.describeCall('NotebookEdit', { notebook_path: 'n.ipynb' }), 'NotebookEdit: n.ipynb')
  assert.strictEqual(runs.describeCall('Grep', { pattern: 'x' }), 'Grep: x')
  assert.strictEqual(runs.describeCall('Skill', { skill: 'co-dev:create-pr' }), 'Skill: co-dev:create-pr')
  assert.strictEqual(runs.describeCall('Agent', { description: 'scan' }), 'Agent: scan')
  assert.strictEqual(runs.describeCall('mcp__plugin_co-dev_github__issue_read', {}), 'issue_read')
  assert.strictEqual(runs.describeCall('TodoWrite', {}), 'TodoWrite')
  assert.strictEqual(runs.describeCall('Bash', { command: 'x'.repeat(80) }), 'Bash: ' + 'x'.repeat(59) + '…')
})

test('run state moves an agent from start through steps to its end and PR', () => {
  let list = []
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12', at: 1 })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12', at: 1 })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a2', label: 'impl:DEV-7', at: 1 })
  assert.deepStrictEqual(runs.visible(list), [])
  list = runs.startRun(list, { runId: 'wf_1', name: 'work-issue-parallel', at: 2 })
  assert.strictEqual(list.length, 1)
  assert.strictEqual(list[0].startedAt, 1)
  assert.strictEqual(runs.hasAgent(list, 'a1'), true)
  assert.strictEqual(runs.hasAgent(list, 'zz'), false)

  list = runs.setStep(list, 'a1', 'Bash: npm test')
  list = runs.finishAgent(list, 'a2', 'failed')
  list = runs.setStep(list, 'a2', 'Bash: ignored')
  assert.strictEqual(runs.tally(list[0]), '1/2 done')
  assert.deepStrictEqual(list[0].agents.map(a => [a.ref, a.step, a.status]), [['12', 'Bash: npm test', 'running'], ['DEV-7', 'failed', 'failed']])

  list = runs.finishAgent(list, 'a1', 'completed')
  list = runs.attachPr(list, { agentId: undefined, haystack: 'gh pr create --head issue-12', url: 'https://github.com/acme/app/pull/40' })
  list = runs.attachPr(list, { agentId: 'a2', haystack: '', url: 'https://github.com/acme/app/pull/41' })
  list = runs.attachPr(list, { agentId: undefined, haystack: 'nothing here #120', url: 'https://github.com/acme/app/pull/42' })
  assert.deepStrictEqual(list[0].agents.map(a => [a.status, a.pr]), [['done', 'https://github.com/acme/app/pull/40'], ['failed', 'https://github.com/acme/app/pull/41']])
  assert.strictEqual(runs.finishAgent(list, 'a1', 'stopped')[0].agents[0].status, 'stopped')
  assert.strictEqual(runs.finishAgent(list, 'a1', 'odd')[0].agents[0].status, 'done')

  assert.strictEqual(runs.runsText(list, 1), 'work-issue-parallel (2/2 done)\n  12 — 0 min — done — https://github.com/acme/app/pull/40\n  DEV-7 — 0 min — failed — https://github.com/acme/app/pull/41')
})

test('phaseOf names what an agent is doing from its tool call', () => {
  const bash = command => runs.phaseOf('Bash', { command })
  assert.strictEqual(bash('LOG=$(mktemp); timeout -k 10 300 node --test tests/a.test.js > "$LOG" 2>&1'), 'testing')
  assert.strictEqual(bash('./gradlew --build-cache :app:testDebugUnitTest --tests FooTest --offline'), 'testing')
  assert.strictEqual(bash('xcodebuild -scheme App -only-testing:AppTests/FooTests test'), 'testing')
  assert.strictEqual(bash('./gradlew assembleDebug'), 'building')
  assert.strictEqual(bash('npx eslint src/a.js'), 'linting')
  assert.strictEqual(bash('./gradlew lintDebug'), 'linting')
  assert.strictEqual(bash("git commit -F - <<'EOF'"), 'committing')
  assert.strictEqual(bash('git checkout -b issue-12 origin/master'), 'branching')
  assert.strictEqual(bash('gh issue view 12 --comments'), 'reading the issue')
  assert.strictEqual(bash('ls'), 'running commands')
  assert.strictEqual(runs.phaseOf('Edit', {}), 'editing')
  assert.strictEqual(runs.phaseOf('Grep', {}), 'exploring')
  assert.strictEqual(runs.phaseOf('mcp__github__issue_read', {}), 'reading the issue')
  assert.strictEqual(runs.phaseOf('TodoWrite', {}), null)
})

test('a lane agent follows its current issue, counts its work and reports each PR', () => {
  const MIN = 60000
  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel', at: 0 })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12+13+DEV-4', at: 0 })
  assert.deepStrictEqual(runs.refsOf('impl:12+13+DEV-4'), ['12', '13', 'DEV-4'])
  assert.deepStrictEqual(runs.refsOf('impl:12+bad ref'), [])
  list = runs.noteCall(list, 'a1', { tool: 'Edit', input: { file_path: '/r/a.js' } })
  list = runs.noteCall(list, 'a1', { tool: 'Bash', input: { command: 'git checkout -b issue-13 origin/master' } })
  list = runs.noteCall(list, 'a1', { tool: 'Bash', input: { command: 'npm test' } })
  list = runs.noteCall(list, 'a1', { tool: 'TodoWrite', input: {} })
  const agent = list[0].agents[0]
  assert.strictEqual(runs.agentName(agent), '13 (2 of 3)')
  assert.strictEqual(runs.agentSummary(agent, 7 * MIN), '7 min · testing (1 edit, 1 test run)')
  assert.strictEqual(agent.step, 'TodoWrite')

  list = runs.finishAgent(list, 'a1', 'completed', { at: 9 * MIN, text: JSON.stringify({ results: [{ success: true }, { success: true }, { success: false }] }) })
  list = runs.noteCall(list, 'a1', { tool: 'Edit', input: {} })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-12', url: 'https://github.com/acme/app/pull/1' })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-13', url: 'https://github.com/acme/app/pull/2' })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-13', url: 'https://github.com/acme/app/pull/2' })
  const done = list[0].agents[0]
  assert.strictEqual(runs.agentName(done), '12 + 13 + DEV-4')
  assert.strictEqual(runs.agentSummary(done, 60 * MIN), '9 min')
  assert.deepStrictEqual([done.status, done.outcome, done.edits, done.prs], ['done', '2 ready, 1 blocked', 1, ['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2']])
  assert.strictEqual(runs.runsText(list, 60 * MIN), 'work-issue-parallel (1/1 done)\n  12 + 13 + DEV-4 — 9 min — 2 ready, 1 blocked — https://github.com/acme/app/pull/1 — https://github.com/acme/app/pull/2')
})

test('outcomeOf reads a single agent report and marks a blocked one as failed', () => {
  assert.deepStrictEqual(runs.outcomeOf('{"success":true,"pr_title":"Fix #12: x","title":"t"}'), { ok: true, text: 'Fix #12: x' })
  assert.deepStrictEqual(runs.outcomeOf('Result:\n{"success":false,"block_reason":"tests fail"}'), { ok: false, text: 'blocked: tests fail' })
  assert.strictEqual(runs.outcomeOf('{"success":true,"summary":"' + 'x'.repeat(200) + '"}').text.length, 80)
  assert.strictEqual(runs.outcomeOf('plain text'), null)
  assert.strictEqual(runs.outcomeOf('{broken'), null)
  assert.strictEqual(runs.outcomeOf(undefined), null)

  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel', at: 0 })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12', at: 0 })
  list = runs.finishAgent(list, 'a1', 'completed', { at: 1, text: '{"success":false,"block_reason":"no tests"}' })
  assert.deepStrictEqual([list[0].agents[0].status, list[0].agents[0].outcome], ['failed', 'blocked: no tests'])
})

test('attachPr matches a Jira key exactly and keeps only the five latest runs', () => {
  let list = []
  for (let i = 1; i <= 6; i++) list = runs.startRun(list, { runId: 'wf_' + i, name: 'code-review-deep', at: i })
  assert.deepStrictEqual(list.map(run => run.runId), ['wf_2', 'wf_3', 'wf_4', 'wf_5', 'wf_6'])

  list = runs.addAgent(list, { runId: 'wf_6', agentId: 'a1', label: 'impl:DEV-1', at: 7 })
  assert.strictEqual(runs.attachPr(list, { haystack: 'DEV-10', url: 'u' }), list)
  assert.strictEqual(runs.attachPr(list, { haystack: 'XDEV-1', url: 'u' })[4].agents[0].pr, null)
  assert.strictEqual(runs.attachPr(list, { haystack: 'title DEV-1: x', url: 'u' })[4].agents[0].pr, 'u')
  assert.strictEqual(runs.runsText([]), 'No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.')
  assert.ok(runs.runsText(list, 7).startsWith('code-review-deep (0/1 done)\n  DEV-1 — 0 min · starting\n\ncode-review-deep (0/0 done)'))
})
