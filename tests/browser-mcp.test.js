'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const root = path.join(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const servers = JSON.parse(read('.mcp.json')).mcpServers
const architecture = read('docs/architecture.md')
const reviewSeo = read('skills/review-seo/SKILL.md')
const readme = read('README.md')

describe('browser MCP servers', () => {
  for (const name of ['playwright', 'playwright-webkit', 'chrome-devtools']) {
    it(`${name} runs with an isolated profile`, () => {
      assert.ok(servers[name].args.includes('--isolated'))
    })

    it(`${name} is documented with its exact command`, () => {
      const command = [servers[name].command, ...servers[name].args].join(' ')
      assert.ok(architecture.includes(`| \`${name}\` | \`${command}\` |`), `docs/architecture.md must show \`${command}\``)
    })
  }

  it('chrome-devtools sends no usage statistics and no CrUX lookups', () => {
    assert.ok(servers['chrome-devtools'].args.includes('--no-usage-statistics'))
    assert.ok(servers['chrome-devtools'].args.includes('--no-performance-crux'))
  })

  it('the README does not ask for Playwright Chromium, which the playwright server never launches', () => {
    assert.ok(!servers.playwright.args.includes('--browser'))
    assert.doesNotMatch(readme, /playwright install (?:--with-deps )?chromium|Playwright Chromium/)
  })
})

describe('review-seo performance source', () => {
  it('never lists Performance as a Lighthouse category', () => {
    assert.doesNotMatch(reviewSeo, /category scores \(Performance/i)
    assert.doesNotMatch(reviewSeo, /four Lighthouse category scores/i)
  })

  it('takes performance from the trace tools', () => {
    assert.match(reviewSeo, /`lighthouse_audit` excludes performance/)
    assert.match(reviewSeo, /`performance_start_trace`/)
    assert.match(reviewSeo, /`performance_analyze_insight`/)
  })
})
