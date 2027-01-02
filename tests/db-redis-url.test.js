'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const ENV_FORM = '${REDIS_URL_<ENV>:-${CACHE_DSN_<ENV>:-${REDIS_URL:-$CACHE_DSN}}}'
const expand = (form, env) => execFileSync('bash', ['-c', `printf %s "${form}"`], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' })

for (const [skill, expectedCommands] of [['query-db', 4], ['analyze-db', 3]]) {
  const text = fs.readFileSync(path.join(__dirname, '..', 'skills', skill, 'SKILL.md'), 'utf8')
  const urls = [...text.matchAll(/redis-cli -u "([^"]*)"/g)].map((m) => m[1])

  describe(`${skill} Redis URL`, () => {
    it('reaches Redis through REDIS_URL first and CACHE_DSN when it is unset or empty', () => {
      assert.equal(urls.length, expectedCommands)
      for (const url of urls) {
        assert.equal(expand(url, { CACHE_DSN: 'redis://cache' }), 'redis://cache', url)
        assert.equal(expand(url, { REDIS_URL: '', CACHE_DSN: 'redis://cache' }), 'redis://cache', url)
        assert.equal(expand(url, { REDIS_URL: 'redis://main', CACHE_DSN: 'redis://cache' }), 'redis://main', url)
        assert.equal(expand(url, { REDIS_URL: 'redis://main' }), 'redis://main', url)
      }
    })

    it('tells how to rewrite that same form for a chosen environment', () => {
      const rule = text.split('\n').find((l) => l.startsWith('**2. Use that environment'))
      assert.ok(rule.includes(`\`${urls[0]}\` as \`${ENV_FORM}\``))
    })
  })
}
