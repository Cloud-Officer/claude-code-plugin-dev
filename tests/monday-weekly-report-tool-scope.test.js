'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skillPath = path.join(__dirname, '..', 'skills', 'monday-weekly-report', 'SKILL.md')
const skill = fs.readFileSync(skillPath, 'utf8')
const lines = skill.split('\n')
const allowedLine = lines.find((l) => l.startsWith('allowed-tools:'))
const allowed = allowedLine
  .slice('allowed-tools:'.length)
  .split(',')
  .map((t) => t.trim())
const body = lines.filter((l) => l !== allowedLine).join('\n')

describe('monday-weekly-report tool scoping', () => {
  it('grants no gcloud command', () => {
    assert.deepEqual(allowed.filter((t) => /gcloud/.test(t)), [])
  })

  it('never calls gcloud in the skill body', () => {
    assert.ok(!/\bgcloud\b/.test(body), 'the skill body uses gcloud, so the grant question must be revisited')
  })

  it('keeps the gmail grant the email delivery step uses', () => {
    assert.ok(allowed.includes('Bash(gmail:*)'), 'Bash(gmail:*) is missing')
    assert.ok(/\bgmail\b/.test(body), 'gmail is no longer documented in the skill body')
  })
})
