'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'write-tests', 'SKILL.md'), 'utf8')
const sweep = skill.match(/Sweep before reporting: `(git diff [^`]+)`/)[1]
const diffCommand = sweep.split(' | ')[0]

const gitArguments = (testPath) => {
  const command = diffCommand.replace(/<test paths?>/, () => testPath).replace(' ...', '')
  const out = spawnSync('sh', ['-c', `git() { printf '%s\\n' "$@"; }; ${command}`], { encoding: 'utf8' })
  return out.stdout.trimEnd().split('\n')
}

describe('write-tests comment sweep quoting', () => {
  it('shows each test path single-quoted', () => {
    assert.match(diffCommand, / -- '<test path>' \.\.\.$/)
  })

  for (const testPath of ['tests/plain.test.js', 'tests/with space.test.js', 'tests/$(echo pwned).test.js', 'tests/a;echo pwned', 'tests/`echo pwned`.js']) {
    it(`passes ${JSON.stringify(testPath)} to git as one literal path`, () => {
      assert.deepEqual(gitArguments(testPath), ['diff', '-U0', 'HEAD', '--', testPath])
    })
  }
})
