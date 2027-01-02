'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'review-pr', 'SKILL.md'), 'utf8')
const SHOW = 'git show "${SHA}":\'<path>\''
const GREP = 'git grep -e \'<pattern>\' "${SHA}"'

describe('review-pr values read from the PR', () => {
  it('gives only single-quoted forms for paths and patterns', () => {
    assert.ok(skill.includes('`' + SHOW + '`'))
    assert.ok(skill.includes('`' + GREP + '`'))
    assert.doesNotMatch(skill, /git show <headRefOid>|git grep <pattern>|\$\{SHA\}:<path>/)
  })

  it('requires single quotes for every value and refuses the ones they cannot hold', () => {
    const rule = skill.split('\n').find(line => line.startsWith('Put every path, branch name, pattern or other value read from the PR'))
    assert.ok(rule)
    assert.match(rule, /on a command line only inside single quotes/)
    assert.match(rule, /contains a single quote or a control character, do not run the command and make the PR `Can't confirm`/)
  })

  it('keeps the reason for the braces around the SHA', () => {
    assert.match(skill, /braces[^\n]*zsh reads `\$SHA:c` as a modifier/)
  })

  it('never double-quotes the branch name of the PR', () => {
    assert.doesNotMatch(skill, /"[^"\s`]*<headRefName>"/)
    assert.ok(skill.includes("git fetch --quiet origin '<headRefName>'"))
  })

  it('reads a file whose name holds shell syntax without running it', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-pr-quoting-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' })
    const sh = (command, sha) => execFileSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8', env: { ...process.env, SHA: sha } })
    const names = ['$(touch pwned).md', 'a;touch pwned;.rb', '`touch pwned`.txt', 'two words.md', 'a"b.md']
    git('init', '-q')
    for (const name of names) fs.writeFileSync(path.join(dir, name), 'text of ' + name + '\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'files')
    const sha = git('rev-parse', 'HEAD').trim()
    for (const name of names) assert.equal(sh(SHOW.replace('<path>', () => name), sha), 'text of ' + name + '\n')
    assert.equal(sh(GREP.replace('<pattern>', () => 'of `touch pwned`'), sha), sha + ':`touch pwned`.txt:text of `touch pwned`.txt\n')
    assert.ok(!fs.existsSync(path.join(dir, 'pwned')))
  })
})
