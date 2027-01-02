'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'ongage', 'SKILL.md'), 'utf8')
const conventions = skill.split('## Request Conventions\n')[1].split('\n## ')[0]
const rule = (conventions.split('\n\n').find((p) => p.startsWith('**Path and query values.**')) || '').replace(/\s+/g, ' ')
const patternAfter = (text) => new RegExp(/`(\^[^`]+\$)`/.exec(rule.split(text)[1])[1])

describe('ongage path and query values', () => {
  it('percent-encodes every value placed in a URL, from the user or from an API response', () => {
    assert.match(rule, /Every value placed in a URL path or query string/)
    assert.match(rule, /API response/)
    assert.match(rule, /is percent-encoded first, leaving only letters, digits, `-`, `_`, `\.`, `~` and `%XX`/)
  })

  it('shows an address whose plus sign survives the query string', () => {
    const [, raw, encoded] = /`([^`]+)` becomes `([^`]+)`/.exec(rule) || []
    assert.equal(raw, 'jane+news@example.com')
    assert.equal(encoded, encodeURIComponent(raw))
  })

  it('accepts only digits in an ID and rejects the rest', () => {
    const id = patternAfter('An ID must be digits only')
    for (const good of ['1', '1112223334']) assert.match(good, id)
    for (const bad of ['', '12a', '1/../2', '1?x=1', '$(id)', '`id`', '1"', '1\n2', '-1']) assert.doesNotMatch(bad, id, JSON.stringify(bad))
    assert.match(rule, /Reject any other ID rather than cleaning it up: report it and do not build the call/)
  })

  it('accepts the alphanumeric contact ID Ongage returns', () => {
    const contactId = patternAfter('the one exception is `<contact_id>`')
    assert.match('5aae312578464ae01f8b4567', contactId)
    for (const bad of ['', '5aae/..', '$(id)', '`id`', '5aae"', '5aae b', '5aae&x=1']) assert.doesNotMatch(bad, contactId, JSON.stringify(bad))
  })
})
