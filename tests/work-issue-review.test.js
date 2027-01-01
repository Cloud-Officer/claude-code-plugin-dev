'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { problems, runners } = require('../hooks/run-guard.js')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const workIssue = read('skills', 'work-issue', 'SKILL.md')
const reviewPr = read('skills', 'review-pr', 'SKILL.md')
const between = (text, from, to) => {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, from)
  return text.slice(start, end)
}

test('work-issue reviews the branch before the PR, in both modes', () => {
  const order = ['**Step 8b — Update the documentation**', '**Step 8c — Commit and review the branch**', '9. **Create PR**', '10. **Update issue if needed**', '11. **Post a tester QA checklist'].map(s => workIssue.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), String(order))
  const batch = ['### P4 —', '### P4b — Review the branches', '### P4c — Open the PRs', '### P5 —'].map(s => workIssue.indexOf(s))
  assert.ok(batch.every((at, i) => at > (batch[i - 1] ?? 0)), String(batch))
})

test('work-issue checks the screens after the code and before tests, PR and review, in both modes', () => {
  const order = ['7. **Implement the changes**', '**Step 7b — Check the screens', '8. **Write and run unit tests**', '**Step 8b — Update the documentation**', '**Step 8c — Commit and review the branch**', '9. **Create PR**'].map(s => workIssue.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), String(order))
  const batch = ['### P3b —', '### P3c — Check the deferred screens', '### P4 —', '### P5 — Post the screens'].map(s => workIssue.indexOf(s))
  assert.ok(batch.every((at, i) => at > (batch[i - 1] ?? 0)), String(batch))
  assert.ok(workIssue.indexOf('**Let the agents check their screens** (every repository') < workIssue.indexOf('**Prepare the build once'))
  assert.match(workIssue, /each parked result with a `coded` commit too/)
  assert.doesNotMatch(workIssue, /[Ss]tep 9b/)
  const step = between(workIssue, '**Step 7b — Check the screens', '8. **Write and run unit tests**')
  assert.match(step, /At most three fix rounds/)
  assert.match(step, /A proof that cannot run is not a wrong screen/)
  assert.match(step, /capture and check again only the screens they reach/)
})

test('review-pr says its level before the review', () => {
  const step = between(reviewPr, '## Step 3 —', '## Step 3b')
  assert.ok(step.indexOf('**Say the level before the review starts**') < step.indexOf('Invoke the `code-review` skill'))
})

test('work-issue opens no PR without a Yes, an acceptance or an explicit choice', () => {
  const step = between(workIssue, '**Step 8c — Commit and review the branch**', '9. **Create PR**')
  assert.match(step, /`auto <branch> --apply`/)
  assert.match(step, /WORK_ISSUE_REVIEW/)
  assert.match(step, /`left to the user` → stop here for this issue: no push, no PR/)
  assert.match(step, /not a `Yes`: ask the user with `AskUserQuestion`/)
  assert.match(between(workIssue, '### P4b', '### P4c'), /\/review-pr auto <branch> <branch>\.\.\. --apply/)
  assert.match(between(workIssue, '9. **Create PR**', '10. **Update issue'), /Do not create the PR until step 8c ended with `Yes` or `accepted`/)
  assert.match(read('skills', 'sprint-quick-wins', 'SKILL.md'), /P4b \(one `\/review-pr auto <branch>\.\.\. --apply` call per repo, before anything is pushed\), then its P4c/)
})

test('review-pr --apply asks first, stops after two rounds and hands every other PR to the user', () => {
  const step = between(reviewPr, '## Step 8b', '\n## Rules')
  assert.match(step, /at most two rounds/)
  assert.ok(step.indexOf('Ask first, then work') < step.indexOf('**Apply**'))
  assert.match(step, /review-state\.js" decisions <PR>/)
  assert.match(step, /--pushed <commit>/)
  assert.match(step, /Every other PR goes to the user with `AskUserQuestion`, never silently/)
  for (const option of ['Fix it', 'Accept what remains', 'Leave it for me']) assert.ok(step.includes('- **' + option + '**'), option)
})

test('review-pr refuses unsafe --apply combinations and never commits work it did not make', () => {
  assert.match(reviewPr, /- `--apply` —[^\n]*Refuse it with `--fix` or `--comment`[^\n]*`--all-open`/)
  const step = between(reviewPr, '## Step 8 —', '## Step 8b')
  assert.match(step, /only when `git status --porcelain` is empty there/)
  assert.match(step, /only when this run created it/)
  assert.match(step, /never by a rebase/)
})

for (const [name, step] of [
  ['review-pr Step 8', between(reviewPr, '## Step 8 —', '## Step 8b')],
  ['work-issue step 8', between(workIssue, '8. **Write and run unit tests**', '**Step 8b — Update the documentation**')]
]) {
  test(name + ' gives a run form and limits the run guard accepts', () => {
    const form = step.match(/`(LOG=\$\(mktemp\); [^`]+)`/)?.[1]
    assert.equal(form, 'LOG=$(mktemp); timeout -k 10 300 <command> > "$LOG" 2>&1; echo "rc=$? log=$LOG"; tail -20 "$LOG"')
    assert.match(step, /at most `300` seconds for tests and lint and `900` for builds/)
    assert.match(step, /leave `timeout` out only when neither `timeout` nor `gtimeout` is installed/)
    assert.match(step, /Send file edits and test runs as separate Bash commands/)

    const filled = (command, limit) => form.replace('<command>', command).replace(' 300 ', ' ' + limit + ' ')
    for (const [command, limit] of [['npm test', 300], ['linters', 300], ['./gradlew test', 900]]) {
      assert.equal(runners(filled(command, limit)).length, 1, command)
      assert.deepEqual(problems(filled(command, limit)).problems, [], command)
    }
    assert.match(problems(filled('npm test', 600)).problems.join(), /over the 300s maximum/)
    assert.match(problems(filled('./gradlew test', 901)).problems.join(), /over the 900s maximum/)
  })
}

test('fixing a branch without a PR points to the run form of Step 8', () => {
  const rules = between(reviewPr, '## Reviewing a branch before its PR exists', '## Step 1 —')
  assert.match(rules, /\*\*Fixing \(Step 8\)\.\*\*[^\n]*in the form Step 8 item 2 gives/)
})

test('auto never raises a level and the verifier checks ticket claims by their own rules', () => {
  assert.match(reviewPr, /review-level\.js" <PR>/)
  assert.match(reviewPr, /never pick a level yourself/)
  const claims = between(read('agents', 'review-finding-verifier.md'), '## Ticket claims', '## Answer')
  assert.match(claims, /steps 3 to 5 do not apply/)
  for (const answer of ['confirmed', 'refuted', 'unproven']) assert.ok(claims.includes('- `' + answer + '` —'), answer)
})

test('a branch review never pushes and commits signed, gated work', () => {
  const rules = between(reviewPr, '## Reviewing a branch before its PR exists', '## Step 1 —')
  assert.match(rules, /Nothing is pushed and `create-pr` is not called/)
  assert.match(rules, /git add -A && node [^\n]*secret-gate\.js" --staged && git commit/)
  assert.match(rules, /gpgsig/)
  assert.match(rules, /`done` holds `conflict` in place of `ci`/)
})

test('nothing refers to the removed visual helpers', () => {
  const { execFileSync } = require('node:child_process')
  const files = execFileSync('git', ['-C', path.join(__dirname, '..'), 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(f => f && !f.startsWith('tests/') && fs.existsSync(path.join(__dirname, '..', f)))
  assert.ok(files.length > 100)
  const found = files.filter(f => /progress_board|co-dev-runs|hooks\/mods|[Pp]rogress board|review-state\.js"? outcome/.test(read(f)))
  assert.deepEqual(found, [])
  assert.ok(!files.includes('tsconfig.json'))
  assert.ok(!('modules' in JSON.parse(read('hooks', 'hooks.json'))))
})
