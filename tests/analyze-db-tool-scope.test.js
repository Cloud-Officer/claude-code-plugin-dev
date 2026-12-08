'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skillPath = path.join(__dirname, '..', 'skills', 'analyze-db', 'SKILL.md')
const skill = fs.readFileSync(skillPath, 'utf8')
const allowed = skill
  .split('\n')
  .find((l) => l.startsWith('allowed-tools:'))
  .slice('allowed-tools:'.length)
  .split(',')
  .map((t) => t.trim())

const introspection = [
  'php bin/console doctrine:mapping:info',
  'php artisan model:show',
  'python manage.py inspectdb',
]

describe('analyze-db tool scoping', () => {
  for (const runner of ['php', 'python', 'ruby', 'npm', 'npx', 'node', 'curl']) {
    it(`grants no bare ${runner} wildcard`, () => {
      assert.ok(!allowed.includes(`Bash(${runner}:*)`), `Bash(${runner}:*) is still granted`)
      assert.ok(!allowed.includes(`Bash(${runner} *)`), `Bash(${runner} *) is still granted`)
    })
  }

  it('pre-approves no curl in any shell', () => {
    assert.deepEqual(allowed.filter((t) => /curl/.test(t)), [])
  })

  it('grants no ruby, npm or npx command at all', () => {
    assert.deepEqual(allowed.filter((t) => /^Bash\((ruby|npm|npx)\b/.test(t)), [])
  })

  for (const command of introspection) {
    it(`grants exactly the documented "${command}" command`, () => {
      assert.ok(allowed.includes(`Bash(${command}:*)`), `Bash(${command}:*) is missing`)
      assert.ok(skill.includes(`\`${command}\``), `${command} is no longer documented in the skill body`)
    })
  }

  it('scopes every php and python grant to a documented introspection command', () => {
    const interpreterGrants = allowed.filter((t) => /^Bash\((php|python)\b/.test(t))
    assert.deepEqual(interpreterGrants.sort(), introspection.map((c) => `Bash(${c}:*)`).sort())
  })
})
