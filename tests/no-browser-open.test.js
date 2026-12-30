'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const skills = path.join(__dirname, '..', 'skills')
const read = (...parts) => fs.readFileSync(path.join(skills, ...parts), 'utf8')
const OPENS_PAGE = /(?:^|[\s;&|(`])(?:xdg-open|open)(?:\s+-\w+(?:\s+"[^"]+")?)*\s+["']?(?:\$\{?\w*(?:url|link)|https?:\/\/)/i

test('the scan recognises commands that open a web page, and nothing else', () => {
  for (const line of ['open -g "$PR_URL"', 'echo x; open "${RELEASE_URL}"', 'xdg-open https://example.com', 'open -a "Google Chrome" $LINK']) assert.match(line, OPENS_PAGE)
  for (const line of ['echo "$PR_URL"', 'xcrun simctl openurl booted <link>', 'gh pr list --state open', 'open the PR link']) assert.doesNotMatch(line, OPENS_PAGE)
})

test('no skill opens a web page by itself', () => {
  const hits = fs.readdirSync(skills, { recursive: true })
    .filter(file => /\.(?:md|js|mjs|sh|py|rb)$/.test(file))
    .flatMap(file => read(file).split('\n').map((line, i) => (OPENS_PAGE.test(line) ? file + ':' + (i + 1) : null)).filter(Boolean))

  assert.deepStrictEqual(hits, [])
})

test('create-pr prints the PR link, and work-issue ends with every link', () => {
  assert.match(read('create-pr', 'SKILL.md'), /echo "\$PR_URL"\n```\n\nPrint the link and never open it in a browser/)
  assert.match(read('work-issue', 'SKILL.md'), /End the run with the full link of every PR it opened/)
})
