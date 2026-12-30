'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { afterEach, beforeEach, describe, it } = require('node:test')
const { pick, impacts } = require('../skills/review-pr/scripts/review-level.js')

let repo
let env

const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const write = files => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true })
    fs.writeFileSync(path.join(repo, name), text)
  }
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', 'c')
  return git('rev-parse', 'HEAD').trim()
}
const impact = (extra = {}) => ['## Impact', '', ...Object.entries({ 'Interfaces / API / message format': 'none', 'Database / migration': 'none', 'SOUP (dependencies)': 'none', 'Risk controls / safety': 'none', 'PII / ePHI / privacy / security': 'none', ...extra }).map(([k, v]) => '- **' + k + ':** ' + v), '', '## Tests', '', '- **Done:** 3'].join('\n')
const run = (before, after, view = {}) => {
  const baseRefOid = write(before)
  const headRefOid = write(after)
  return pick('7', { env, git: args => git(...args), gh: () => JSON.stringify({ title: 'Fix #1: x', body: impact(), baseRefOid, headRefOid, ...view }) })
}
const level = (...args) => run(...args).level

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-level-'))
  env = {}
  git('init', '-q', '-b', 'master')
})

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

describe('review level', () => {
  it('is low for docs, copy, assets and formatting only', () => {
    assert.equal(level({ 'a.js': 'if (a) {\n  b()\n}\n' }, { 'README.md': 'x\n', 'docs/security.md': 'x\n', 'config/locales/fr.yml': 'a: b\n', 'logo.png': 'x', 'a.js': 'if (a) {\n    b()\n}\n\n' }), 'low')
  })

  it('is medium for a contained change', () => {
    assert.equal(level({ 'a.js': 'x\n' }, { 'a.js': 'y\n' }), 'medium')
  })

  it('does not call an indentation change in Python formatting', () => {
    assert.equal(level({ 'a.py': 'if a:\n  b()\n  c()\n' }, { 'a.py': 'if a:\n    b()\n    c()\n' }), 'medium')
  })

  it('treats prompts and requirement files as behaviour, not docs', () => {
    assert.equal(level({}, { 'skills/x/SKILL.md': 'x\n' }), 'medium')
    assert.equal(level({}, { 'agents/a.md': 'x\n' }), 'medium')
    assert.equal(level({}, { 'requirements.txt': 'x\n' }), 'high')
  })

  it('is high for a feature, a dependency or an API definition', () => {
    assert.equal(level({}, { 'a.js': 'x\n' }, { title: 'Feat #1: x' }), 'high')
    assert.equal(level({}, { 'a.js': 'y\n' }, { body: '- [x] New feature (adds functionality)\n' + impact() }), 'high')
    assert.equal(level({}, { 'a.js': 'z\n' }, { body: '- [ ] New feature (adds functionality)\n' + impact() }), 'medium')
    assert.equal(level({}, { 'yarn.lock': 'x\n' }), 'high')
    assert.equal(level({}, { 'api/openapi.yaml': 'x\n' }), 'high')
  })

  it('counts only product lines toward the size limit', () => {
    const lines = n => 'x\n'.repeat(n)
    assert.equal(level({}, { 'a.js': lines(300), 'tests/a.test.js': lines(900), 'dist/a.js': lines(900), 'README.md': lines(900) }), 'medium')
    assert.equal(level({}, { 'b.js': lines(301) }), 'high')
  })

  it('is high when a changed function is used in three other files', () => {
    const use = 'total()\n'
    const before = { 'sum.js': 'function total() {\n  return 1\n}\n', 'a.js': use, 'b.js': use, 'c.test.js': use, 'd.md': use }
    assert.equal(level(before, { 'sum.js': 'function total() {\n  return 2\n}\n' }), 'medium')
    const found = run({ 'c.js': use }, { 'sum.js': 'function total() {\n  return 3\n}\n' })
    assert.equal(found.level, 'high')
    assert.match(found.reasons[0], /total is used in 3 other files/)
  })

  it('ignores a function name declared in several files', () => {
    const declared = 'function render() {\n  return 1\n}\n'
    assert.equal(level({ 'z.js': declared, 'a.js': declared, 'b.js': 'render()\n', 'c.js': 'render()\n', 'd.js': 'render()\n' }, { 'z.js': 'function render() {\n  return 2\n}\n' }), 'medium')
  })

  it('is xhigh on a sensitive path even when the Impact lines say none', () => {
    for (const file of ['db/migrate/1_add.rb', 'db/schema.rb', 'app/auth/login.rb', 'src/UserPermissions.kt', 'lib/privacy.js']) assert.equal(level({}, { [file]: file }), 'xhigh', file)
  })

  it('matches whole path words and skips tests', () => {
    for (const file of ['app/authors.rb', 'tests/auth.test.js', 'skills/migrate-code/SKILL.md']) assert.equal(level({}, { [file]: file }), 'medium', file)
  })

  it('takes the highest match', () => {
    const found = run({}, { 'a.js': 'x\n', 'yarn.lock': 'x\n' }, { title: 'Feat #1: x', body: impact({ 'Risk controls / safety': 'changes the dose check' }) })
    assert.deepEqual([found.level, found.reasons], ['xhigh', ['the PR body states an impact on risk']])
  })

  it('follows WORK_ISSUE_REVIEW, ignores off, and refuses max, ultra and typos', () => {
    env = { WORK_ISSUE_REVIEW: 'LOW' }
    assert.equal(level({}, { 'db/migrate/1.rb': 'x\n' }), 'low')
    env = { WORK_ISSUE_REVIEW: 'off' }
    assert.equal(level({}, { 'db/migrate/1.rb': 'y\n' }), 'xhigh')
    for (const value of ['max', 'ultra', 'hihg']) {
      env = { WORK_ISSUE_REVIEW: value }
      assert.throws(() => level({}, { 'a.js': value }), /must be off, low, medium, high, xhigh/)
    }
  })
})

describe('review level of a branch without a PR', () => {
  let records
  const runBranch = (after, options, message = 'Fix #1: x') => {
    const base = write({ 'a.js': 'x\n' })
    git('update-ref', 'refs/remotes/origin/master', base)
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master')
    git('checkout', '-q', '-b', 'issue-1')
    write(after)
    git('commit', '-q', '--amend', '-m', message)
    const read = file => {
      const name = path.basename(file, '.md')
      if (!(name in records)) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return records[name]
    }
    return pick('issue-1', { env, read, git: args => git(...args), gh: () => assert.fail('no PR to read') }, options)
  }

  beforeEach(() => {
    records = {}
  })

  it('reads the impact from the change record', () => {
    records['issue-1'] = impact({ 'Database / migration': 'new column' })
    const found = runBranch({ 'a.js': 'y\n' })
    assert.deepEqual([found.pr, found.level, found.reasons], ['issue-1', 'xhigh', ['the change record states an impact on database']])
  })

  it('falls back to the diff without a record', () => {
    assert.equal(runBranch({ 'a.js': 'y\n' }).level, 'medium')
  })

  it('is high for a Feat commit or a feature ticket', () => {
    assert.equal(runBranch({ 'a.js': 'y\n' }, {}, 'Feat #1: x').level, 'high')
    git('checkout', '-q', 'master')
    git('branch', '-q', '-D', 'issue-1')
    assert.equal(runBranch({ 'a.js': 'z\n' }, { feature: true }).level, 'high')
  })

  it('reads every record of a combined branch and refuses a missing one', () => {
    records['issue-2'] = impact()
    records['issue-3'] = impact({ 'Risk controls / safety': 'dose check' })
    assert.equal(runBranch({ 'a.js': 'y\n' }, { issues: ['issue-2', 'issue-3'] }).level, 'xhigh')
    git('checkout', '-q', 'master')
    git('branch', '-q', '-D', 'issue-1')
    assert.throws(() => runBranch({ 'a.js': 'z\n' }, { issues: ['issue-2', 'issue-9'] }), /no change record for issue-9/)
  })
})

describe('impact lines', () => {
  it('ignores none, placeholders, comments and other sections', () => {
    assert.deepEqual(impacts(impact({ 'Database / migration': 'None.', 'SOUP (dependencies)': '[none or what]' }) + '\n- **Risk:** yes'), [])
    assert.deepEqual(impacts('## Impact\n<!-- - **Risk controls:** x -->\n'), [])
    assert.deepEqual(impacts(null), [])
  })

  it('still reads an impact after a comment that is never closed', () => {
    assert.deepEqual(impacts('## Impact\n<!-- a --><!-- b\n- **Risk controls:** dose check\n'), ['risk'])
  })

  it('reads the sub-bullets of a combined PR', () => {
    assert.deepEqual(impacts('## Impact\r\n\r\n- **Interfaces / API:**\r\n  - **#1:** none\r\n  - **#2:** new field\r\n- **Database / migration:**\r\n  - **#1:** none\r\n'), ['interfaces'])
  })
})
