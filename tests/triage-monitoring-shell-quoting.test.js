'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'triage-monitoring', 'SKILL.md'), 'utf8')
const investigate = skill.split('\n## Step 5: Investigate\n')[1].split('\n## ')[0]
const command = investigate.match(/`(git -C [^`]+)`/)[1]
const rule = investigate.split('\n').find((l) => l.startsWith('**Shell values.**'))

const argsSeenByGit = (values) => {
  const filled = command.replace(/<([^>]+)>/g, (_, name) => values[name] ?? name)
  const script = `git() { printf '%s\\0' "$@"; }\n${filled}`
  return execFileSync('bash', ['-c', script], { encoding: 'utf8' }).split('\0').slice(0, -1)
}

describe('triage-monitoring sub-agent git log', () => {
  const cases = [
    ['a plain path', 'src/Foo.php'],
    ['a path with a space', 'App/Video Player/PlayerView.swift'],
    ['a command substitution', 'src/$(echo pwned).php'],
    ['a backtick substitution', 'src/`echo pwned`.php'],
    ['a command separator', 'src/a; echo pwned'],
    ['a double quote', 'src/"a".php'],
    ['a unicode path', 'src/été.php']
  ]
  for (const [name, file] of cases) {
    it(`passes ${name} to git unchanged, as one argument`, () => {
      assert.deepEqual(argsSeenByGit({ repo: '/tmp/my repo', date: '2026-12-25 $(id)', path: file }), ['-C', '/tmp/my repo', 'log', '--since=2026-12-25 $(id)', '--oneline', '--', file])
    })
  }
})

describe('triage-monitoring query text', () => {
  const form = investigate.match(/```bash\n(newrelic [\s\S]*?)```/)[1]

  it('reaches the New Relic CLI unchanged, quotes and shell syntax included', () => {
    const query = "SELECT count(*) FROM Log WHERE appName = 'x' AND message LIKE '%$(echo pwned)%`id`'"
    const script = `newrelic() { printf '%s\\0' "$@"; }\n${form.replace('<query>', () => query)}`
    assert.deepEqual(execFileSync('bash', ['-c', script], { encoding: 'utf8' }).split('\0').slice(0, -1), ['nrql', 'query', '--query', query])
  })

  it('is the only exception to the single-quote refusal', () => {
    assert.match(investigate, /The text of a query \(NRQL, SQL\) is the one exception/)
  })
})

describe('triage-monitoring merged pull requests', () => {
  it('are listed from the repository, not from the workspace root', () => {
    assert.ok(investigate.includes("`cd '<repo>' && gh pr list --state merged --search 'merged:>=<date>'`"))
  })
})

describe('triage-monitoring shell value rule', () => {
  it('is part of every sub-agent prompt', () => {
    assert.ok(rule, 'no shell value rule in Step 5')
    assert.match(rule, /in every sub-agent's prompt/)
  })

  it('requires single quotes around every value', () => {
    assert.match(rule, /every value placed in a shell command is single-quoted/i)
  })

  it('refuses a value that contains a single quote', () => {
    assert.match(rule, /contains a single quote is refused/)
  })
})
