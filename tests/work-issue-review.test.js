'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
const workIssue = read('skills', 'work-issue', 'SKILL.md')
const reviewPr = read('skills', 'review-pr', 'SKILL.md')
const between = (text, from, to) => {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start, from)
  return text.slice(start, end)
}

test('work-issue reviews after the PR opens and before the QA checklist', () => {
  const order = ['9. **Create PR**', '**Step 9b — Review the PR**', '10. **Update issue if needed**', '11. **Post a tester QA checklist'].map(s => workIssue.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), String(order))
  const batch = ['### P4 —', '### P4b —', '### P5 —'].map(s => workIssue.indexOf(s))
  assert.ok(batch.every((at, i) => at > (batch[i - 1] ?? 0)), String(batch))
})

test('work-issue checks the screens after the code and before tests, PR and review, in both modes', () => {
  const order = ['7. **Implement the changes**', '**Step 7b — Check the screens', '8. **Write and run unit tests**', '**Step 8b — Update the documentation**', '9. **Create PR**', '**Step 9b — Review the PR**'].map(s => workIssue.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), String(order))
  const batch = ['### P3b —', '### P3c — Check the deferred screens', '### P4 —', '### P5 — Post the screens'].map(s => workIssue.indexOf(s))
  assert.ok(batch.every((at, i) => at > (batch[i - 1] ?? 0)), String(batch))
  assert.ok(workIssue.indexOf('**Let the agents check their screens** (every repository') < workIssue.indexOf('**Prepare the build once'))
  assert.match(workIssue, /each parked result with a `coded` commit too/)
  assert.doesNotMatch(workIssue, /[Ss]tep 8c/)
  const step = between(workIssue, '**Step 7b — Check the screens', '8. **Write and run unit tests**')
  assert.match(step, /At most three fix rounds/)
  assert.match(step, /A proof that cannot run is not a wrong screen/)
  assert.match(step, /capture and check again only the screens they reach/)
})

test('review-pr says its level before the review and closes every PR that is not Yes', () => {
  const step = between(reviewPr, '## Step 3 —', '## Step 3b')
  assert.ok(step.indexOf('**Say the level before the review starts**') < step.indexOf('Invoke the `code-review` skill'))
  assert.match(between(reviewPr, '## Step 8b', '\n## Rules'), /outcome <PR> <accepted\|left>/)
  assert.doesNotMatch(reviewPr, /mcp__co-dev__progress_board/)
})

test('work-issue calls review-pr auto --apply, never posts, and never skips silently', () => {
  const step = between(workIssue, '**Step 9b — Review the PR**', '10. **Update issue')
  assert.match(step, /`auto <PR> --apply`/)
  assert.match(step, /Never add `--post`/)
  assert.match(step, /WORK_ISSUE_REVIEW/)
  assert.match(step, /`left to the user` → stop here/)
  assert.match(step, /not a `Yes`: ask the user with `AskUserQuestion`/)
  assert.match(between(workIssue, '### P4b', '### P5'), /\/review-pr auto <PR> <PR>\.\.\. --apply/)
  assert.match(workIssue, /only after P4b ended with `Yes` or `accepted`/)
  assert.match(read('skills', 'sprint-quick-wins', 'SKILL.md'), /P4b \(one `\/review-pr auto <PR>\.\.\. --apply` call per repo\)/)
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

test('auto never raises a level and the verifier checks ticket claims by their own rules', () => {
  assert.match(reviewPr, /review-level\.js" <PR>/)
  assert.match(reviewPr, /never pick a level yourself/)
  const claims = between(read('agents', 'review-finding-verifier.md'), '## Ticket claims', '## Answer')
  assert.match(claims, /steps 3 to 5 do not apply/)
  for (const answer of ['confirmed', 'refuted', 'unproven']) assert.ok(claims.includes('- `' + answer + '` —'), answer)
})
