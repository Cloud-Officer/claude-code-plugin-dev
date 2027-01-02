'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { ROOT, loadHelpers, workflowScript } = require('../scripts/workflow-helpers.js')

const { buildImplementPrompt } = loadHelpers(
  workflowScript('work-issue'),
  ['REF_PATTERN', 'TRACKER_REF', 'branchName', 'fence', 'branchSteps', 'screenSteps', 'buildImplementPrompt'],
  { defaultBranch: 'master', testRules: '', proofBuild: '', proofGuide: '', swiftRulesDir: '' },
)

const HISTORY_CHECK = 'write the key line to a `mktemp` file with the Write tool, run `git log -S "$(cat -- "<file>")"` on the code involved (never paste source text into the command)'
const PASTED_LINE = /git log -S (?!"\$\(cat -- "<file>"\)")/

const squash = text => text.replace(/\s+/g, ' ').trim()

function workflowAuthorsBlock(skill) {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8')
  const start = doc.indexOf('## For workflow authors')
  assert.ok(start >= 0, skill + ' has no "For workflow authors" section')
  const block = /```text\n([\s\S]*?)\n```/.exec(doc.slice(start))
  assert.ok(block, skill + ' has no text block under "For workflow authors"')
  return block[1]
}

for (const issue of [{ tracker: 'github', ref: '42' }, { tracker: 'jira', ref: 'PROJ-7' }]) {
  test('implement prompt carries the code-standards comment block verbatim (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    assert.ok(prompt.includes(squash(workflowAuthorsBlock('code-standards'))))
    assert.ok(prompt.includes('Never comment on code that is NOT there'))
  })

  for (const skill of ['write-tests', 'run-linters']) {
    test('implement prompt carries the ' + skill + ' block verbatim (' + issue.tracker + ')', () => {
      assert.ok(squash(buildImplementPrompt(issue)).includes(squash(workflowAuthorsBlock(skill))))
    })
  }

  test('implement prompt bounds every run and says what to do when a run makes no progress (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    assert.ok(prompt.includes('timeout -k 10 300 <command> > "$LOG" 2>&1'))
    assert.ok(prompt.includes('Send file edits and test runs as separate Bash commands'))
    assert.ok(prompt.includes('Never run the full suite when the repository has CI tests'))
    assert.ok(prompt.includes('The tests gate is never waived'))
  })

  test('implement prompt does not defer test rules to a skill the agent cannot load (' + issue.tracker + ')', () => {
    assert.doesNotMatch(buildImplementPrompt(issue), /rather than from a restatement here/)
  })

  test('implement prompt carries the docs gate before the commit (' + issue.tracker + ')', () => {
    const prompt = buildImplementPrompt(issue)
    const docs = prompt.indexOf('Docs are a HARD GATE')
    assert.ok(docs >= 0)
    assert.ok(docs < prompt.indexOf('Commit on your branch'))
    assert.ok(prompt.includes('docs/architecture.md'))
    assert.ok(prompt.includes('`docs_status`'))
  })

  test('implement prompt reruns a stale or masked pass instead of reporting it (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    assert.ok(prompt.includes('It is stale when a tracked file changed after that run'))
    assert.ok(prompt.includes('without `set -o pipefail` or `PIPESTATUS`'))
    assert.ok(prompt.includes('rerun the tests instead'))
    assert.ok(prompt.indexOf('rerun the tests instead') < prompt.indexOf('Commit on your branch'))
  })

  test('implement prompt revert-checks a bug test after the fix passes and before the commit (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    const revert = prompt.indexOf('Revert check (Bug), after the fix passes')
    assert.ok(revert > prompt.indexOf('the regression test must FAIL before the fix and PASS after'))
    assert.ok(revert < prompt.indexOf('Commit on your branch'))
    const rule = prompt.slice(revert, prompt.indexOf('fix the test, then check again', revert))
    for (const part of ['revert only the fix and keep the test', '`git add -N`', '`git apply -R`', 'fail on its assertion', '`git status` are back to the fixed state', 'never git checkout, restore or stash']) {
      assert.ok(rule.includes(part), 'revert check lacks ' + part)
    }
  })

  test('implement prompt labels a bug root cause Proven, Inferred or Unknown (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    assert.ok(prompt.includes('`Root cause (Proven|Inferred|Unknown): <cause>; revert check: <result>`'))
    assert.ok(prompt.includes('Proven only when the bug was reproduced and the revert check failed as expected'))
  })

  test('implement prompt checks why reported behaviour exists before changing it (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    const check = prompt.indexOf(HISTORY_CHECK)
    assert.ok(check >= 0)
    assert.doesNotMatch(prompt, PASTED_LINE)
    assert.ok(prompt.slice(check, check + 500).includes('`success:false` with `needs_input`'))
  })

  test('implement prompt stops after three cascading fixes and asks (' + issue.tracker + ')', () => {
    const prompt = squash(buildImplementPrompt(issue))
    const strikes = prompt.indexOf('Three strikes: when three successive fixes each make a different test or check fail, stop fixing')
    assert.ok(strikes >= 0)
    assert.ok(prompt.slice(strikes, strikes + 300).includes('`success:false` with `needs_input` reporting the chain'))
  })

  test('implement prompt sweeps untracked and committed branch work for added comments (' + issue.tracker + ')', () => {
    const prompt = buildImplementPrompt(issue)
    assert.ok(prompt.includes("git add -N . && git diff -U0 origin/master -- . | grep -E '^\\+[[:space:]]*(#|//|/\\*|\\*)'"))
    assert.doesNotMatch(prompt, /git diff -U0 HEAD/)
  })
}

test('sequential work-issue sweeps untracked and committed branch work for added comments', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'work-issue', 'SKILL.md'), 'utf8')
  const sweep = "git add -N . && git diff -U0 \"origin/$DEFAULT_BRANCH\" -- . | grep -E '^\\+[[:space:]]*(#|//|/\\*|\\*)'"
  assert.equal(doc.split(sweep).length - 1, 2)
  assert.doesNotMatch(doc, /git diff -U0 HEAD/)
})

test('sequential work-issue carries the stale-pass, revert, cause-label, intentional-behaviour and three-strikes rules', () => {
  const doc = squash(fs.readFileSync(path.join(ROOT, 'skills', 'work-issue', 'SKILL.md'), 'utf8'))
  assert.ok(doc.includes('it is **stale** when a tracked file changed after that run'))
  assert.ok(doc.includes('without `set -o pipefail` or `PIPESTATUS`'))
  const revert = doc.indexOf('run the **revert check**')
  assert.ok(revert > doc.indexOf('Bug fixes need a regression test that fails before the fix and passes after'))
  for (const part of ['revert only the fix and keep the test', '`git apply -R`', 'fail on its assertion', 'never `git checkout`, `restore` or `stash`']) {
    assert.ok(doc.slice(revert, revert + 700).includes(part), 'revert check lacks ' + part)
  }
  assert.ok(doc.includes('`Root cause (Proven|Inferred|Unknown): <cause>; revert check: <result>`'))
  assert.ok(doc.includes('a revert check that sees it fail again with only the fix reverted, and a `Root cause (Proven|Inferred|Unknown):` line'))
  const intent = doc.indexOf(HISTORY_CHECK)
  assert.ok(intent >= 0)
  assert.doesNotMatch(doc, PASTED_LINE)
  assert.ok(doc.slice(intent, intent + 400).includes('ask the user with `AskUserQuestion`'))
  assert.ok(doc.slice(intent, intent + 450).includes('`needs_input`'))
  const strikes = doc.indexOf('**Three strikes.**')
  assert.ok(strikes > doc.indexOf('## No-progress checks'))
  assert.ok(doc.slice(strikes, strikes + 400).includes('ask the user with `AskUserQuestion`'))
  assert.ok(doc.slice(strikes, strikes + 400).includes('`success:false` with `needs_input`'))
})

test('work-issue, its workflow and create-pr agree on where the change record lives', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
  const dir = '$(git rev-parse --path-format=absolute --git-common-dir)/co-dev/change-records/'
  assert.ok(read('skills', 'work-issue', 'SKILL.md').includes('RECORD="' + dir + '$BRANCH.md"'))
  assert.ok(read('skills', 'create-pr', 'SKILL.md').includes('RECORD="' + dir + '$CURRENT_BRANCH.md"'))
  assert.ok(buildImplementPrompt({ ref: '42', tracker: 'github' }).includes(dir + 'issue-42.md'))
})

test('the change record headings match in the skill and the implement prompt, with bracketed placeholders', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'work-issue', 'SKILL.md'), 'utf8')
  const prompt = buildImplementPrompt({ ref: '42', tracker: 'github' })
  const labels = ['## Design', '- **Chosen:** [', '- **Decided by:** [', '- **AI calls:** [', '## Impact', '- **Interfaces / API / message format:** [', '- **Database / migration:** [', '- **SOUP (dependencies):** [', '- **Risk controls / safety:** [', '- **PII / ePHI / privacy / security:** [', '## Tests', '- **Planned:** [', '- **Done:** [', '## Docs', '- **Updated:** [', 'Root cause (Proven|Inferred|Unknown): <cause>; revert check: <result>', '## Visual proof', '## Differences from plan', 'Write it for a human reviewer']
  for (const label of labels) {
    assert.ok(doc.includes(label), 'SKILL.md lacks ' + label)
    assert.ok(prompt.includes(label), 'implement prompt lacks ' + label)
  }
  const exactNone = 'When behaviour does not change, write exactly `none` on an Impact line, with no explanation, also for a change that only adds tests. A dependency, schema or risk control the change touches is still described, even when behaviour stays the same.'
  assert.ok(squash(doc).includes(exactNone))
  assert.ok(squash(prompt).includes(exactNone))
  assert.doesNotMatch(doc, /three architect agents/)
})

test('a combined PR fills each template line per issue instead of pointing to appended records', () => {
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')
  const createPr = read('skills', 'create-pr', 'SKILL.md')
  const workIssue = read('skills', 'work-issue', 'SKILL.md')
  assert.doesNotMatch(createPr, /See the change record of each issue below/)
  assert.ok(createPr.includes('**issue branches**'))
  assert.ok(createPr.includes('    - **#124:** Jane Doe'))
  assert.doesNotMatch(createPr, /#123: AI \(obvious\)\. #124/)
  assert.ok(workIssue.includes('pass `create-pr` the **issue branches** argument'))
  assert.doesNotMatch(workIssue, /change record as the body addendum/)
})
