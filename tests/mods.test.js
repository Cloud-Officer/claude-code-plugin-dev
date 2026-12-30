'use strict'

const { test, before } = require('node:test')
const assert = require('node:assert')

const REPO = { repo: 'acme/app', jira: 'https://acme.atlassian.net' }
let links
let report
let runs

before(async () => {
  links = await import('../hooks/mods/links.mjs')
  report = await import('../hooks/mods/report.mjs')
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
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12' })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12' })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a2', label: 'impl:DEV-7' })
  assert.deepStrictEqual(runs.visible(list), [])
  list = runs.startRun(list, { runId: 'wf_1', name: 'work-issue-parallel' })
  assert.strictEqual(list.length, 1)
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

  assert.strictEqual(runs.runsText(list), 'work-issue-parallel (2/2 done)\n  12 — done — https://github.com/acme/app/pull/40\n  DEV-7 — failed — https://github.com/acme/app/pull/41')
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
  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel' })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12+13+DEV-4' })
  assert.deepStrictEqual(runs.refsOf('impl:12+13+DEV-4'), ['12', '13', 'DEV-4'])
  assert.deepStrictEqual(runs.refsOf('impl:12+bad ref'), [])
  list = runs.noteCall(list, 'a1', { tool: 'Edit', input: { file_path: '/r/a.js' } })
  list = runs.noteCall(list, 'a1', { tool: 'Bash', input: { command: 'git checkout -b issue-13 origin/master' } })
  list = runs.noteCall(list, 'a1', { tool: 'Bash', input: { command: 'npm test' } })
  list = runs.noteCall(list, 'a1', { tool: 'TodoWrite', input: {} })
  const agent = list[0].agents[0]
  assert.strictEqual(runs.agentName(agent), '13 (2 of 3)')
  assert.strictEqual(runs.agentSummary(agent), 'testing (1 edit, 1 test run)')
  assert.strictEqual(agent.step, 'TodoWrite')

  list = runs.finishAgent(list, 'a1', 'completed', { text: JSON.stringify({ results: [{ success: true }, { success: true }, { success: false }] }) })
  list = runs.noteCall(list, 'a1', { tool: 'Edit', input: {} })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-12', url: 'https://github.com/acme/app/pull/1' })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-13', url: 'https://github.com/acme/app/pull/2' })
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-13', url: 'https://github.com/acme/app/pull/2' })
  const done = list[0].agents[0]
  assert.strictEqual(runs.agentName(done), '12 + 13 + DEV-4')
  assert.strictEqual(runs.agentSummary(done), '')
  assert.deepStrictEqual([done.status, done.outcome, done.edits, done.prs], ['done', '2 ready, 1 blocked', 1, ['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2']])
  assert.strictEqual(runs.runsText(list), 'work-issue-parallel (1/1 done)\n  12 + 13 + DEV-4 — 2 ready, 1 blocked — https://github.com/acme/app/pull/1 — https://github.com/acme/app/pull/2')
})

test('outcomeOf reads a single agent report and marks a blocked one as failed', () => {
  assert.deepStrictEqual(runs.outcomeOf('{"success":true,"pr_title":"Fix #12: x","title":"t"}'), { ok: true, text: 'Fix #12: x' })
  assert.deepStrictEqual(runs.outcomeOf('Result:\n{"success":false,"block_reason":"tests fail"}'), { ok: false, text: 'blocked: tests fail' })
  assert.strictEqual(runs.outcomeOf('{"success":true,"summary":"' + 'x'.repeat(200) + '"}').text.length, 80)
  assert.strictEqual(runs.outcomeOf('plain text'), null)
  assert.strictEqual(runs.outcomeOf('{broken'), null)
  assert.strictEqual(runs.outcomeOf(undefined), null)

  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel' })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12' })
  list = runs.finishAgent(list, 'a1', 'completed', { text: '{"success":false,"block_reason":"no tests"}' })
  assert.deepStrictEqual([list[0].agents[0].status, list[0].agents[0].outcome], ['failed', 'blocked: no tests'])
})

test('attachPr matches a Jira key exactly and keeps only the five latest runs', () => {
  let list = []
  for (let i = 1; i <= 6; i++) list = runs.startRun(list, { runId: 'wf_' + i, name: 'code-review-deep' })
  assert.deepStrictEqual(list.map(run => run.runId), ['wf_2', 'wf_3', 'wf_4', 'wf_5', 'wf_6'])

  list = runs.addAgent(list, { runId: 'wf_6', agentId: 'a1', label: 'impl:DEV-1' })
  assert.strictEqual(runs.attachPr(list, { haystack: 'DEV-10', url: 'u' }), list)
  assert.strictEqual(runs.attachPr(list, { haystack: 'XDEV-1', url: 'u' })[4].agents[0].pr, null)
  assert.strictEqual(runs.attachPr(list, { haystack: 'title DEV-1: x', url: 'u' })[4].agents[0].pr, 'u')
  assert.strictEqual(runs.runsText([]), 'No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.')
  assert.ok(runs.runsText(list).startsWith('code-review-deep (0/1 done)\n  DEV-1 — starting\n\ncode-review-deep (0/0 done)'))
})

function fenced(file, marker) {
  const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', file), 'utf8')
  const at = text.indexOf(marker)
  const start = text.lastIndexOf('```', at)
  const end = text.indexOf('```', at)

  return text.slice(text.indexOf('\n', start) + 1, end)
}

test('each skill report template still matches its card detector', () => {
  assert.match(report.cardTitle(fenced('skills/review-pr/SKILL.md', '| PR | Ticket | Does the job?')), /^Review · 2 PRs: 1 Yes · 1 No$/)
  assert.strictEqual(report.cardTitle(fenced('skills/verify-resolved-issues/SKILL.md', '# Verify Resolved Issues — Dry Run').replace(/: [A-Z]$/gm, ': 1')), 'Resolved issues · 1 verified · 1 not verified · 2 skipped · 1 errored')
  assert.match(fenced('skills/review-aws-cost/SKILL.md', 'Verified recurring saving identified'), /\| Verified recurring saving identified \| /)
})

test('progress gates follow the work-issue agents and the parent\'s proof and PR', async () => {
  const progress = await import('../hooks/mods/progress.mjs')
  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel', toolUseId: 't' })
  list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a1', label: 'impl:12+13' })
  list = runs.finishAgent(list, 'a1', 'completed', { text: '{"results":[{"ref":"12","success":true,"test_status":"ok","docs_status":"","proof_targets":[]},{"ref":"13","success":false,"block_reason":"no"}]}' })
  list = progress.noteProof(list, 'node proof.js publish-jira --key DEV-1 a.png')
  list = runs.attachPr(list, { haystack: 'gh pr create --head issue-12', url: 'https://github.com/acme/app/pull/5' })

  assert.deepStrictEqual(progress.gatesOf(list[0], '12'), { design: 'done', challenge: 'skipped', implement: 'done', tests: 'done', docs: 'failed', proof: 'skipped', pr: 'done', review: 'pending' })
  assert.strictEqual(progress.refState(list[0], '13'), 'blocked')
  assert.deepStrictEqual(progress.runBand(list[0]), ['work-issue · 2/2 done', '12 PR #5', '13 blocked'])
  assert.strictEqual(progress.fit(['a · b', 'ccc', 'dddd'], 12), 'a · b · +2')
  assert.deepStrictEqual(progress.noProgress('x work-issue progress check (co-dev hook). A run hit its hard limit and was killed (rc=124). Tell the user. No progress: `jest` ran again and no file changed since its previous run. Read the log.'), ['A run hit its hard limit and was killed (rc=124).', 'No progress: `jest` ran again and no file changed since its previous run.'])
})

const HEAD = 'a'.repeat(40)
const PR = 'https://github.com/acme/app/pull/5'
const state = 'node "/p/skills/review-pr/scripts/review-state.js" '
const historyOut = (pr, mode = 'first', head = HEAD, repo = 'app') => JSON.stringify({ pr, url: 'https://github.com/acme/' + repo + '/pull/' + pr, head, mode }, null, 2)
const verdictRow = (pr, merge) => '| ' + pr + " | #1 | Yes | Yes | **" + merge + '** |'

test('a review shows its level, each stage and its end from the calls it makes', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  const shown = []
  let list = []
  const then = next => {
    list = next
    shown.push(reviews.reviewState(list[0]) + ': ' + reviews.reviewText(list[0]))
  }
  then(reviews.noteReviewOutput(list, state + 'history 5', historyOut(5)))
  then(reviews.noteReviewOutput(list, 'node review-level.js 5', JSON.stringify({ pr: 5, level: 'high', reasons: ['new "x" feature'] }, null, 2)))
  assert.strictEqual(list[0].reason, 'new "x" feature')
  then(reviews.noteReviewCall(list, 'Skill', { skill: 'code-review', args: 'high 5 --include-nits' }))
  list = reviews.noteReader(reviews.noteReader(list, 'r1', false), 'r2', false)
  then(reviews.noteReader(list, 'r1', true))
  then(reviews.noteReviewCall(list, 'Agent', { subagent_type: 'co-dev:review-finding-verifier', prompt: 'head ' + HEAD }))
  then(reviews.noteReviewOutput(list, state + 'record 5 < /tmp/f.json', 'recorded\n'))
  then(reviews.noteReviewOutput(list, state + 'report 5', verdictRow(5, 'No')))
  then(reviews.noteReviewOutput(list, state + 'decisions 5', JSON.stringify([{ number: 1, pr: 5, decision: 'auto' }, { number: 2, pr: 5, decision: 'ask' }], null, 2)))
  then(reviews.noteReviewCall(list, 'AskUserQuestion', {}))
  then(reviews.noteReviewAnswer(list))
  then(reviews.noteReviewOutput(list, state + 'history 5 --pushed ' + HEAD, historyOut(5, 'follow-up')))
  then(reviews.noteReviewOutput(list, state + 'report 5', verdictRow(5, 'Yes')))
  assert.deepStrictEqual(shown, [
    'running: PR #5 reading the ticket',
    'running: PR #5 [high] reading the ticket',
    'running: PR #5 [high] code review',
    'running: PR #5 [high] code review (1/2 reviewers done)',
    'running: PR #5 [high] checking findings',
    'running: PR #5 [high] writing the report',
    'failed: PR #5 [high] No',
    'running: PR #5 [high] fixing 1, asking 1',
    'question: PR #5 [high] waiting for your answer',
    'running: PR #5 [high] fixing 1, asking 1',
    'running: PR #5 [high] checking the fixes',
    'done: PR #5 [high] Yes',
  ])
  const closed = value => reviews.noteReviewOutput(list, state + 'outcome 5 ' + value, JSON.stringify({ pr: 5, url: PR, outcome: value }, null, 2))[0]
  assert.deepStrictEqual(['accepted', 'skipped'].map(value => reviews.reviewState(closed(value))), ['done', 'skipped'])
  assert.strictEqual(reviews.reviewState({ ...closed('left'), verdict: 'No' }), 'failed')
})

test('reviews of several PRs and repositories stay apart, and unrelated calls change nothing', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  let list = reviews.noteReviewOutput([], 'for p in 5 6; do ' + state + 'history "$p"; done', historyOut(5) + '\n' + historyOut(6, 'follow-up', 'b'.repeat(40)))
  assert.deepStrictEqual(reviews.reviewBand(list), ['review', 'PR #5 reading the ticket', 'PR #6 checking earlier items'])
  list = reviews.noteReviewOutput(list, state + 'history 5', historyOut(5, 'first', HEAD, 'api'))
  assert.strictEqual(list.length, 3)
  assert.strictEqual(reviews.reviewOf(list, PR).stage, 'reading the ticket')
  assert.strictEqual(reviews.noteReviewCall(list, 'Agent', { subagent_type: 'Explore', prompt: HEAD }), list)
  assert.strictEqual(reviews.noteReviewCall(list, 'Skill', { skill: 'co-dev:review-pr', args: 'auto 5' }), list)
  assert.strictEqual(reviews.noteReviewOutput(list, 'cat report.md', verdictRow(5, 'Yes')), list)
  assert.deepStrictEqual(reviews.dropAbandoned(list), [])
})

test('the gates follow checked screens, the review of each PR, and a combined PR', async () => {
  const progress = await import('../hooks/mods/progress.mjs')
  const reviews = await import('../hooks/mods/reviews.mjs')
  let list = runs.startRun([], { runId: 'wf_1', name: 'work-issue-parallel' })
  for (const ref of ['12', '13', '14']) {
    list = runs.addAgent(list, { runId: 'wf_1', agentId: 'a' + ref, label: 'impl:' + ref })
    list = runs.finishAgent(list, 'a' + ref, 'completed', { text: JSON.stringify({ ref, success: true, test_status: 'ok', docs_status: 'ok', proof_targets: ['home'], proof_state: ref === '12' ? 'checked' : 'deferred' }) })
  }
  list = runs.attachPr(list, { haystack: 'gh pr create --title "Feat #12: x" Closes #12 Fixes #13 see #14', url: PR })
  const gates = (ref, all) => { const { proof, pr, review } = progress.gatesOf(list[0], ref, all); return [proof, pr, review] }
  const going = reviews.noteReviewOutput([], state + 'history 5', historyOut(5))
  assert.deepStrictEqual(gates('12', going), ['done', 'done', 'running'])
  assert.deepStrictEqual(gates('13', going), ['pending', 'done', 'running'])
  assert.deepStrictEqual(gates('14', going), ['pending', 'pending', 'pending'])
  assert.deepStrictEqual(progress.GATES.map(([key]) => key), ['design', 'challenge', 'implement', 'proof', 'tests', 'docs', 'pr', 'review'])
})

test('the review todo never ticks the PR gate, whatever the order', async () => {
  const progress = await import('../hooks/mods/progress.mjs')
  const todo = (content, status) => ({ content, status })
  const list = [todo('Design', 'completed'), todo('Implement', 'completed'), todo('Review the PR', 'in_progress'), todo('Create PR', 'completed')]
  assert.deepStrictEqual((({ pr, review }) => [pr, review])(progress.todoGates(list)), ['done', 'running'])
  assert.deepStrictEqual((({ pr, review }) => [pr, review])(progress.todoGates(list.slice(0, 3))), ['skipped', 'running'])
})

test('two review steps in one command are both read', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  const list = reviews.noteReviewOutput([], state + 'history 5', historyOut(5))
  const both = reviews.noteReviewOutput(list, state + "record 5 <<'EOF'\n{}\nEOF\n" + state + 'report 5', 'recorded\n' + verdictRow(5, 'Yes'))
  assert.strictEqual(reviews.reviewText(both[0]), 'PR #5 Yes')
})

test('a review set aside leaves the line and ignores other questions until its next step', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  const going = reviews.noteReviewOutput([], state + 'history 5', historyOut(5))
  const paused = reviews.pauseReviews(going)
  assert.strictEqual(going.some(reviews.isReviewShown), true)
  assert.strictEqual(paused.some(reviews.isReviewShown), false)
  assert.strictEqual(reviews.noteReviewCall(paused, 'AskUserQuestion', {})[0].isAsking, false)
  assert.strictEqual(reviews.noteReviewOutput(paused, state + 'record 5', 'recorded').some(reviews.isReviewShown), true)
  assert.deepStrictEqual(reviews.noteReviewCall([], 'Skill', { skill: 'code-review', args: 'high 455' }), [])
})

test('a review that ends without a fix round is not running, and its last question shows on the line', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  let list = reviews.noteReviewOutput([], state + 'history 5', historyOut(5))
  list = reviews.noteReviewOutput(list, state + 'report 5', verdictRow(5, 'No'))
  assert.strictEqual(reviews.reviewState(list[0]), 'failed')
  assert.deepStrictEqual(reviews.reviewBand(reviews.noteReviewCall(list, 'AskUserQuestion', {})), ['review', 'PR #5 waiting for your answer'])
  const fixing = reviews.noteReviewOutput(list, state + 'decisions 5', JSON.stringify([{ number: 1, pr: 5, decision: 'auto' }], null, 2))
  assert.strictEqual(reviews.reviewText(fixing[0]), 'PR #5 fixing 1')
  const fixed = reviews.noteReviewOutput(fixing, state + 'outcome 5 fixed', JSON.stringify({ pr: 5, url: PR, outcome: 'fixed' }, null, 2))
  assert.strictEqual(reviews.reviewText(fixed[0]), 'PR #5 fixes pushed, not reviewed again')
  assert.strictEqual(reviews.reviewState(fixed[0]), 'pending')
})

test('the level stays while the commit is the same and goes with a new review', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  let list = reviews.noteReviewOutput([], state + 'history 5', historyOut(5))
  list = reviews.noteReviewOutput(list, 'node review-level.js 5', JSON.stringify({ pr: 5, level: 'high', reasons: ['x'] }, null, 2))
  const levelAfter = (mode, head) => reviews.noteReviewOutput(list, state + 'history 5', historyOut(5, mode, head))[0].level
  assert.strictEqual(levelAfter('follow-up', HEAD), 'high')
  assert.strictEqual(levelAfter('follow-up', 'b'.repeat(40)), null)
  assert.strictEqual(levelAfter('first', HEAD), null)
})

test('a card keeps its own review when the next issue starts', async () => {
  const reviews = await import('../hooks/mods/reviews.mjs')
  let list = reviews.noteReviewOutput([], state + 'history 5', historyOut(5), 'card-a')
  list = reviews.moveCard(list, 'card-a', 'card-a2')
  assert.strictEqual(reviews.moveCard(list, 'card-b', 'card-b2')[0].card, 'card-a2')
  assert.strictEqual(reviews.moveCard(reviews.noteReviewOutput([], state + 'history 5', historyOut(5)), null, 'card-b')[0].card, null)
  const skipped = reviews.noteReviewOutput([], state + 'outcome 5 skipped', JSON.stringify({ pr: 5, url: PR, outcome: 'skipped' }, null, 2), 'card-c')
  assert.strictEqual(skipped[0].card, 'card-c')
  assert.strictEqual(reviews.noteReviewOutput([], state + 'history 9', historyOut(9), 'card-a2', true)[0].card, null)
})
