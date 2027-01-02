'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'sendgrid', 'SKILL.md'), 'utf8')
const conventions = skill.split('## Request Conventions\n')[1].split('\n## ')[0]
const rule = conventions.split('\n\n').find((p) => p.startsWith('**Path and query values.**'))

const codeSpans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1])
const rejected = () => {
  const clause = rule.split(/reject any value containing/)[1].split(':')[0]
  const spans = codeSpans(clause)
  if (/a backtick/.test(clause)) spans.push('`')
  return spans
}

const buildUrl = (value) => {
  if (rejected().some((c) => value.includes(c))) return null
  return `https://api.sendgrid.com/v3/suppression/bounces/${encodeURIComponent(value)}`
}

describe('sendgrid one-time API key file', () => {
  const safety = skill.split('## Safety Rules\n')[1]
  const keyRule = safety.split('\n- ').find((p) => p.startsWith('**Creating an API key**')).replace(/\s+/g, ' ')
  const pattern = () => new RegExp(codeSpans(keyRule).find((span) => span.startsWith('^')))

  it('quotes the file name in the redirect', () => {
    assert.ok(keyRule.includes("`jq -r '.api_key' > '<file>'`"))
    assert.doesNotMatch(skill, /> <file>/)
  })

  it('checks the path before the key is created', () => {
    const check = keyRule.split(/(?<=\.) (?=[A-Z])/).find((s) => s.includes('must match'))
    assert.ok(check, 'no check on the file path')
    assert.match(check, /^Before creating the key/)
    assert.ok(check.includes('`^[A-Za-z0-9._/-]+$`'))
    assert.match(check, /reject anything else/)
  })

  it('accepts plain paths and refuses names that lose the secret or run as a command', () => {
    for (const good of ['key.txt', 'secrets/sendgrid-key_1.txt', '/tmp/key', '.key']) assert.match(good, pattern())
    for (const bad of ['', 'sendgrid key.txt', 'a;id', '$(id)', '`id`', "a'b", 'a"b', 'a\nb', '~/key', 'a>b', 'a|b']) assert.doesNotMatch(bad, pattern(), JSON.stringify(bad))
  })
})

describe('sendgrid path and query values', () => {
  it('Request Conventions states the encoding and rejection rule', () => {
    assert.ok(rule, 'Request Conventions has no **Path and query values.** paragraph')
    assert.match(rule, /percent-encoded/)
    assert.ok(rule.includes('jane%40example.com'))
    for (const c of ['$', '"']) assert.ok(rejected().includes(c), `rule does not reject ${c}`)
    assert.ok(rejected().includes('`'), 'rule does not reject a backtick')
  })

  it('covers values taken from API responses as well as user input', () => {
    assert.match(rule, /API response/)
  })

  it('rejects values that would expand inside a double-quoted curl URL', () => {
    for (const bad of ['$(id)@example.com', '`id`@example.com', 'a"b@example.com', '${HOME}@x.com']) {
      assert.equal(buildUrl(bad), null, bad)
    }
  })

  it('encodes values that would otherwise redirect the request to another endpoint', () => {
    for (const value of ['../../teammates/admin', 'jane@example.com?x=1', 'jane@example.com#frag', 'a b&c=d']) {
      const url = buildUrl(value)
      assert.ok(url, value)
      const segment = url.slice('https://api.sendgrid.com/v3/suppression/bounces/'.length)
      assert.doesNotMatch(segment, /[/?#& @=]/, value)
    }
    assert.equal(buildUrl('jane@example.com'), 'https://api.sendgrid.com/v3/suppression/bounces/jane%40example.com')
  })
})

describe('sendgrid header values', () => {
  const headerRule = conventions.split('\n\n').find((p) => p.startsWith('**Subusers (`on-behalf-of`).**')).replace(/\s+/g, ' ')
  const sentence = headerRule.split(/(?<=\.) (?=[A-Z])/).find((s) => s.startsWith('Every value'))
  const pattern = () => new RegExp(codeSpans(sentence).find((span) => span.startsWith('^')))

  it('applies one pattern to every value written into a header, the partner account ID included', () => {
    assert.ok(sentence, 'no rule covers every header value')
    assert.match(sentence, /^Every value written into a header/)
    assert.ok(sentence.includes('`<account_id>`'))
    assert.match(sentence, /subuser username/)
    assert.match(sentence, /API response/)
    assert.ok(sentence.includes('`^[A-Za-z0-9._@+-]+$`'))
  })

  it('rejects a bad value instead of cleaning it up', () => {
    assert.match(sentence, /anything else is rejected rather than cleaned up/)
    assert.match(sentence, /do not build the call/)
  })

  it('accepts usernames and account IDs and refuses anything the shell or the header would interpret', () => {
    for (const good of ['acct_123', 'sub-user.1', 'jane+ops@example.com', '7']) assert.match(good, pattern())
    for (const bad of ['', '$(id)', '`id`', 'a"b', "a'b", 'a b', 'a\nX-Evil: 1', 'a\\b', 'é']) assert.doesNotMatch(bad, pattern(), JSON.stringify(bad))
  })
})
