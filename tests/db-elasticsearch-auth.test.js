'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const AUTH_HEADER = '-H "Authorization: ApiKey $ES_API_KEY"'

for (const [skill, expectedCommands] of [['query-db', 3], ['analyze-db', 5]]) {
  const text = fs.readFileSync(path.join(__dirname, '..', 'skills', skill, 'SKILL.md'), 'utf8')
  const commands = [...text.matchAll(/curl -s "\$ES_URL[^`\n]*/g)].map((m) => m[0])
  const rule = text.split('\n').find((l) => l.startsWith('**Elasticsearch API key'))

  describe(`${skill} Elasticsearch authentication`, () => {
    it('sends the API key in every command', () => {
      assert.equal(commands.length, expectedCommands)
      for (const command of commands) assert.ok(command.includes(AUTH_HEADER), command)
    })

    it('leaves the header out when the key is unset, without stopping', () => {
      assert.ok(rule, 'no API key rule')
      assert.ok(rule.includes(AUTH_HEADER))
      assert.match(rule, /when it is unset, leave the header out/)
      assert.match(rule, /never stop or ask for it/)
    })

    it('resolves the key per environment like every other variable', () => {
      assert.ok(rule, 'no API key rule')
      assert.ok(rule.includes('${ES_API_KEY_<ENV>:-$ES_API_KEY}'))
    })
  })
}

describe('query-db Elasticsearch execution note', () => {
  it('names the header', () => {
    const text = fs.readFileSync(path.join(__dirname, '..', 'skills', 'query-db', 'SKILL.md'), 'utf8')
    const note = text.split('\n').find((l) => l.startsWith('- **Elasticsearch**: Use `curl`'))
    assert.ok(note.includes(AUTH_HEADER))
  })
})
