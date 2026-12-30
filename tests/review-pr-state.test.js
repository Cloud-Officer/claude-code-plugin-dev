'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { afterEach, beforeEach, describe, it } = require('node:test')
const state = require('../skills/review-pr/scripts/review-state.js')

const HEADER = '| PR | Ticket | Does the job? | Free of blockers? | Merge? |'
const LAST_REPORT = [HEADER, '| --- | --- | --- | --- | --- |', '| 7 | #1 | No | No | **No** |', '', '- T1 met — Adds', '', '1. **Sum is wrong (bug).** Why. Fix: it.'].join('\n')

let root
let repo
let deps
let view
let base
let reviewed
let head

const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const commit = (files, message) => {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text)
  git('add', '-A')
  git('commit', '-q', '-m', message)
  return git('rev-parse', 'HEAD').trim()
}

const evidence = (line, quote, file = 'sum.js') => ({ path: file, line, quote })
const bug = (extra = {}) => ({ tag: 'bug', verdict: 'confirmed', decision: 'auto', title: 'Total is wrong', why: 'It subtracts', trigger: 'A user opens the total', fix: 'Add', evidence: [evidence(3, 'return a - b')], ...extra })
const findings = (extra = {}) => ({ pr: 7, head, ticket: '#1', done: ['review', 'ticket', 'design', 'conventions', 'ci'], items: [{ status: 'met', text: 'Adds', evidence: [evidence(1, 'const old = 1')] }], fixes: [], shouldFix: [], ...extra })
const followUp = (extra = {}) => findings({ done: ['earlier', 'fix-diff', 'ci'], earlier: [{ number: 1, title: 'Sum is wrong', status: 'fixed', detail: 'it adds now' }], ...extra })
const posted = (extra = {}) => ({ author: { login: 'boss' }, authorAssociation: 'MEMBER', body: LAST_REPORT, submittedAt: '2026-01-02T00:00:00Z', commit: { oid: reviewed }, ...extra })
const start = options => state.history('7', { fresh: false, ...options }, deps)

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pr-state-'))
  repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'master')
  commit({ 'other.js': 'one\n' }, 'base')
  git('checkout', '-q', '-b', 'feature')
  reviewed = commit({ 'sum.js': 'const old = 1\nfunction sum(a, b) {\n  return a * b\n}\n' }, 'feature')
  git('checkout', '-q', 'master')
  base = commit({ 'other.js': 'one\ntwo\n' }, 'master moves')
  git('checkout', '-q', 'feature')
  git('merge', '-q', '--no-edit', 'master')
  head = commit({ 'sum.js': 'const old = 1\nfunction sum(a, b) {\n  return a - b\n}\n' }, 'fix')

  view = { number: 7, author: { login: 'dev' }, baseRefName: 'master', baseRefOid: base, headRefOid: head, reviews: [], comments: [] }
  deps = {
    git: args => (args[0] === 'fetch' ? '' : git(...args)),
    gh: args => (args[0] === 'pr' ? JSON.stringify(view) : args[0] === 'repo' ? '{"nameWithOwner":"Acme/app"}' : 'boss\n'),
    now: () => '2026-01-03T00:00:00Z',
    stateDir: path.join(root, 'state'),
  }
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('review-pr mode', () => {
  it('is a first review when nobody reviewed the PR', () => {
    assert.equal(start().mode, 'first')
  })

  it('is a follow-up on a posted review, with only the lines the author changed since', () => {
    view.reviews = [posted()]
    view.comments = [{ author: { login: 'dev' }, authorAssociation: 'MEMBER', body: 'Fixed', createdAt: '2026-01-02T01:00:00Z' }]
    const found = start()
    assert.equal(found.mode, 'follow-up')
    assert.equal(found.reviewedHead, reviewed)
    assert.deepEqual(found.touched, { 'sum.js': [3] })
    assert.deepEqual(found.replies.map(r => r.body), ['Fixed'])
    assert.equal(found.ticketItems, 1)
  })

  it('marks the place where a fix only deleted lines the PR had added', () => {
    view.headRefOid = commit({ 'sum.js': 'const old = 1\nfunction sum(a, b) {\n}\n' }, 'delete')
    view.reviews = [posted()]
    assert.deepEqual(start().touched, { 'sum.js': [2, 3] })
  })

  it('survives a rebase of the branch', () => {
    git('checkout', '-q', '-B', 'rebased', 'master')
    head = commit({ 'sum.js': 'const old = 1\nfunction sum(a, b) {\n  return a - b\n}\n' }, 'rebased')
    view.headRefOid = head
    view.reviews = [posted()]
    assert.deepEqual(start().touched, { 'sum.js': [3] })
  })

  it('ignores a report posted by the PR author, an outsider or for another PR', () => {
    for (const extra of [{ author: { login: 'dev' } }, { author: { login: 'x' }, authorAssociation: 'NONE' }, { body: LAST_REPORT.replace('| 7 |', '| 8 |') }]) {
      view.reviews = [posted(extra)]
      assert.equal(start().mode, 'first')
    }
  })

  it('reads the reviewed commit of a posted comment from its hidden line', () => {
    const comment = { author: { login: 'boss' }, authorAssociation: 'MEMBER', createdAt: '2026-01-02T00:00:00Z' }
    view.comments = [{ ...comment, body: LAST_REPORT }]
    assert.equal(start().mode, 'first')
    view.comments = [{ ...comment, body: LAST_REPORT + '\n<!-- co-dev:review-pr head=' + reviewed + ' -->' }]
    assert.equal(start().reviewedHead, reviewed)
  })

  it('does a full review again only with --fresh', () => {
    view.reviews = [posted()]
    assert.equal(start({ fresh: true }).mode, 'first')
  })

  it('follows up on a report that was printed but never posted', () => {
    start()
    assert.deepEqual(state.record('7', findings(), deps), [])
    state.report(['7'], deps)
    const next = start()
    assert.equal(next.mode, 'follow-up')
    assert.equal(next.sameHead, true)
    assert.deepEqual(next.touched, {})
  })
})

describe('review-pr record', () => {
  it('refuses a citation that is not at the PR head', () => {
    start()
    for (const [bad, message] of [[evidence(3, 'return a * b'), /does not contain/], [evidence(99, 'return a - b'), /does not contain/], [evidence(1, 'const', 'gone.js'), /does not exist/], [evidence(3, ''), /needs path, line and a quote/]]) {
      assert.match(state.record('7', findings({ fixes: [bug({ evidence: [bad] })] }), deps).join('\n'), message)
    }
  })

  it('refuses a bug with no evidence, no trigger or no confirmation', () => {
    start()
    for (const [extra, message] of [[{ evidence: [] }, /no evidence/], [{ trigger: '' }, /trigger is missing/], [{ verdict: 'plausible' }, /verdict "confirmed"/]]) {
      assert.match(state.record('7', findings({ fixes: [bug(extra)] }), deps).join('\n'), message)
    }
  })

  it('refuses an unchecked file:line in a sentence', () => {
    start()
    assert.match(state.record('7', findings({ fixes: [bug({ why: 'See sum.js:3' })] }), deps).join('\n'), /move the file:line/)
  })

  it('refuses findings for another head or without history', () => {
    assert.match(state.record('7', findings(), deps).join('\n'), /run history/)
    start()
    assert.match(state.record('7', findings({ head: reviewed }), deps).join('\n'), /run history again/)
  })

  it('ties every open ticket item to one fix', () => {
    start()
    const items = [{ status: 'not met', text: 'Adds', detail: 'it subtracts' }]
    assert.match(state.record('7', findings({ items }), deps).join('\n'), /needs a fix tagged "ticket T1"/)
    assert.deepEqual(state.record('7', findings({ items, fixes: [{ tag: 'ticket T1', decision: 'auto', title: 'Add', why: 'Missing', fix: 'Add it' }] }), deps), [])
  })
})

describe('review-pr decisions', () => {
  const ask = (extra = {}) => bug({ decision: 'ask', question: 'Which total?', options: [{ label: 'Net', effect: 'Hides tax' }, { label: 'Gross', effect: 'Shows tax' }], ...extra })
  const errors = extra => state.record('7', findings(extra), deps).join('\n')

  beforeEach(() => start())

  it('refuses a finding with no valid decision, but not an overlap', () => {
    for (const decision of [undefined, 'fix', 'none']) assert.match(errors({ fixes: [bug({ decision })] }), /fixes\[0\]: decision must be "auto" or "ask"/)
    const entry = { verdict: 'confirmed', title: 'Name', why: 'Rule', fix: 'Rename', evidence: [evidence(3, 'return a - b')] }
    assert.match(errors({ shouldFix: [entry] }), /shouldFix\[0\]: decision must be/)
    assert.equal(errors({ shouldFix: [{ ...entry, overlap: true }] }), '')
  })

  it('refuses a question a person could not answer', () => {
    assert.equal(errors({ fixes: [ask()] }), '')
    assert.match(errors({ fixes: [ask({ question: ' ' })] }), /needs a question/)
    const option = { label: 'Net', effect: 'Hides tax' }
    for (const options of [undefined, [option], Array(5).fill(option), [option, { label: 'Gross' }], [option, null]]) assert.match(errors({ fixes: [ask({ options })] }), /needs 2 to 4 options/)
  })

  it("never fixes a can't tell ticket item alone", () => {
    const items = [{ status: "can't tell", text: 'Fast', detail: 'no target' }]
    const fix = { ...ask(), tag: 'ticket T1' }
    assert.match(errors({ items, fixes: [{ ...fix, decision: 'auto' }] }), /needs the decision "ask"/)
    assert.equal(errors({ items, fixes: [fix] }), '')
  })

  it('lists the items with the numbers of the report', () => {
    assert.throws(() => state.decisions(['7'], deps), /no recorded findings/)
    const overlap = { overlap: true, title: 'Conflicts with 8', why: 'Same file', fix: 'Rebase' }
    assert.equal(errors({ fixes: [bug(), ask({ title: 'Which total' })], shouldFix: [overlap] }), '')
    const list = state.decisions(['7'], deps)
    assert.deepEqual(list.map(d => [d.number, d.pr, d.decision]), [[1, 7, 'auto'], [2, 7, 'ask'], [3, 7, 'none']])
    assert.equal(list[1].options.length, 2)
    const text = state.report(['7'], deps)
    for (const d of list) assert.ok(text.includes(d.number + '. **' + d.title))
    assert.deepEqual(JSON.parse(state.main(['decisions', '7'], deps)), list)
  })

  it('refuses the head GitHub shows until it is the pushed commit', () => {
    assert.throws(() => state.main(['history', '7', '--pushed', reviewed], deps), /does not show the pushed commit/)
    assert.equal(JSON.parse(state.main(['history', '7', '--pushed', head], deps)).head, head)
    for (const args of [['history', '7', '--pushed'], ['history', '7', '--pushed', 'abc'], ['report', '7', '--pushed', head]]) assert.throws(() => state.main(args, deps), /usage/)
  })
})

describe('review-pr follow-up', () => {
  beforeEach(() => {
    view.reviews = [posted()]
    start()
  })

  it('refuses a new bug outside the lines changed since the last review', () => {
    const old = bug({ evidence: [evidence(1, 'const old = 1')] })
    assert.match(state.record('7', followUp({ fixes: [old] }), deps).join('\n'), /not caused by the changes since the last review/)
    assert.deepEqual(state.record('7', followUp({ fixes: [{ ...old, severe: 'data loss' }] }), deps), [])
  })

  it('accepts a bug the fix introduced', () => {
    assert.deepEqual(state.record('7', followUp({ fixes: [bug()] }), deps), [])
  })

  it('refuses new should-fix and ticket items', () => {
    const shouldFix = [{ verdict: 'confirmed', title: 'Name', why: 'Rule', fix: 'Rename', evidence: [evidence(3, 'return a - b')] }]
    assert.match(state.record('7', followUp({ shouldFix }), deps).join('\n'), /no new should-fix item/)
    const items = [...findings().items, ...findings().items]
    assert.match(state.record('7', followUp({ items }), deps).join('\n'), /new ticket items/)
    assert.deepEqual(state.record('7', followUp({ items, ticketChanged: 'a comment added it' }), deps), [])
  })

  it('needs a status for every earlier item and carries the open ones', () => {
    assert.match(state.record('7', followUp({ earlier: [] }), deps).join('\n'), /earlier 1: no status given/)
    const open = [{ number: 1, title: 'Sum is wrong', status: 'not fixed', detail: 'it subtracts' }]
    assert.match(state.record('7', followUp({ earlier: open }), deps).join('\n'), /no item carries "earlier": 1/)
    assert.deepEqual(state.record('7', followUp({ earlier: open, fixes: [bug({ earlier: 1 })] }), deps), [])
  })

  it('says Yes once the earlier items are fixed', () => {
    state.record('7', followUp(), deps)
    const text = state.report(['7'], deps)
    assert.match(text, /\| 7 \| #1 \| Yes \| Yes \| \*\*Yes\*\* \|/)
    assert.match(text, /Since the last review — 1 of 1 item closed/)
    assert.match(text, /- Earlier 1 fixed — Sum is wrong: it adds now/)
  })
})

describe('review-pr report', () => {
  it('prints the same report for the same record and refuses an unrecorded PR', () => {
    start()
    assert.throws(() => state.report(['7'], deps), /no recorded findings/)
    state.record('7', findings({ fixes: [bug()] }), deps)
    const first = state.report(['7'], deps)
    assert.equal(state.report(['7'], deps), first)
    assert.match(first, /^1\. \*\*Total is wrong \(bug\)\.\*\* It subtracts \(`sum\.js:3`\)\. Happens when: A user opens the total\. Fix: Add\.$/m)
  })

  it('works out each column', () => {
    const first = { mode: 'first' }
    const columns = extra => Object.values(state.verdict(findings(extra), first)).slice(0, 3)
    assert.deepEqual(columns(), ['Yes', 'Yes', 'Yes'])
    assert.deepEqual(columns({ fixes: [bug()] }), ['Yes', 'No', 'No'])
    assert.deepEqual(columns({ items: [] }), ["Can't confirm", 'Yes', "Can't confirm"])
    assert.deepEqual(columns({ items: [{ status: 'not met' }], fixes: [{ tag: 'ticket T1' }] }), ['No', 'Yes', 'No'])
    assert.deepEqual(columns({ done: ['review'] }), ['Yes', "Can't confirm", "Can't confirm"])
  })

  it('names the reviewed commit in the posted comment only', () => {
    start()
    state.record('7', findings(), deps)
    assert.doesNotMatch(state.report(['7'], deps), /<!--/)
    assert.ok(state.comment('7', deps).includes('<!-- co-dev:review-pr head=' + head + ' -->'))
  })
})

describe('review-pr on a branch without a PR', () => {
  const branch = 'issue-1'
  const open = () => state.history(branch, { fresh: false }, deps)
  const first = (extra = {}) => findings({ pr: branch, done: ['review', 'ticket', 'design', 'conventions', 'conflict'], ...extra })
  const reviewBranch = () => {
    open()
    assert.deepEqual(state.record(branch, first(), deps), [])
    return state.report([branch], deps)
  }

  beforeEach(() => {
    git('branch', '-q', '-m', 'feature', branch)
    git('update-ref', 'refs/remotes/origin/master', base)
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master')
    view.headRefName = branch
    view.isCrossRepository = false
    const { gh } = deps
    deps.gh = args => {
      if (args[0] === 'pr' && args[2] !== '7') throw new Error('no PR for ' + args[2])
      return gh(args)
    }
  })

  it('reads the local head and the default branch, with nothing pushed', () => {
    const found = open()
    assert.deepEqual([found.pr, found.head, found.base, found.mode], [branch, head, base, 'first'])
  })

  it('says Yes without a build but not without the conflict check', () => {
    assert.match(reviewBranch(), /^\| Branch \|[\s\S]*\| issue-1 \| #1 \| Yes \| Yes \| \*\*Yes\*\* \|/)
    state.record(branch, first({ done: ['review', 'ticket', 'design', 'conventions', 'ci'] }), deps)
    assert.match(state.report([branch], deps), /did not run: conflict/)
  })

  it('follows up after a fix commit, on the lines of the fix only', () => {
    reviewBranch()
    const reviewedHead = head
    commit({ 'sum.js': 'const old = 1\nfunction sum(a, b) {\n  return a + b\n}\n' }, 'fix again')
    const found = open()
    assert.deepEqual([found.mode, found.reviewedHead, found.touched], ['follow-up', reviewedHead, { 'sum.js': [3] }])
  })

  it('is what the PR opened from that branch follows up on', () => {
    reviewBranch()
    const found = start()
    assert.deepEqual([found.pr, found.mode, found.reviewedHead, found.sameHead], [7, 'follow-up', head, true])
  })

  it('does not carry over to a fork that uses the same branch name', () => {
    reviewBranch()
    view.isCrossRepository = true
    assert.equal(start().mode, 'first')
  })

  it('starts again when the branch was recreated under the same name', () => {
    reviewBranch()
    git('checkout', '-q', '-B', branch, 'master')
    commit({ 'new.js': 'x\n' }, 'other work')
    assert.equal(open().mode, 'first')
  })

  it('starts again when the reviewed work was merged and the branch reopened', () => {
    reviewBranch()
    git('checkout', '-q', 'master')
    git('merge', '-q', '--no-ff', '--no-edit', branch)
    view.baseRefOid = git('rev-parse', 'HEAD').trim()
    git('update-ref', 'refs/remotes/origin/master', 'HEAD')
    git('checkout', '-q', '-B', branch, 'master')
    view.headRefOid = commit({ 'new.js': 'x\n' }, 'reopened')
    assert.deepEqual([open().mode, start().mode], ['first', 'first'])
  })

  it('refuses a mix with PRs, a pushed commit, a comment and unsafe names', () => {
    for (const bad of [['report', '7', branch], ['history', branch, '--pushed', head], ['history', '-x'], ['history', 'a..b'], ['outcome', '7', 'left']]) assert.throws(() => state.main(bad, deps), /usage|unknown command/, bad.join(' '))
    assert.throws(() => state.main(['comment', branch], deps), /no PR to comment on/)
  })
})
