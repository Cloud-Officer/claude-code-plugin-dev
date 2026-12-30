'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const skills = path.join(__dirname, '..', 'skills')
const read = (...parts) => fs.readFileSync(path.join(skills, ...parts), 'utf8')
const OPENS_PAGE = [
  /(?<![\w.:-])(?<!(?:--state|-s)\s+)(?:xdg-)?open\s+(?:-[^;&|]*?\s)?["']?(?:\$|<|https?:\/\/)/,
  /["'`](?:[\w/]*\/)?(?:xdg-)?open["'`]\s*,\s*\[/,
  /(?<![\w.:-])gh\s+(?:browse\b|\w+\s+\w+\b.*\s--web\b)/
]
const opensPage = line => OPENS_PAGE.some(pattern => pattern.test(line))

test('the scan recognises commands that open a web page, and nothing else', () => {
  const opening = ['open -g "$PR_URL"', 'echo x; open "${RELEASE_URL}"', 'xdg-open https://example.com', 'open -a "Google Chrome" $LINK', 'open -a Safari "$PR"', 'open "$(gh pr view --json url -q .url)"', 'open "<PR URL>"', "open -a 'Google Chrome' <url>", 'open --background https://example.com', '/usr/bin/open "$PR_URL"', "execSync('open https://example.com')", "spawn('open', [url])", 'gh pr view 5 --web', 'gh browse']
  const harmless = ['echo "$PR_URL"', 'xcrun simctl openurl booted <link>', 'gh pr list --state open --json url', 'gh pr list --state open --repo "$REPO"', 'open the PR link']

  assert.deepStrictEqual(opening.filter(line => !opensPage(line)), [])
  assert.deepStrictEqual(harmless.filter(opensPage), [])
})

test('no skill opens a web page by itself', () => {
  const hits = fs.readdirSync(skills, { recursive: true })
    .filter(file => /\.(?:md|js|mjs|sh|py|rb)$/.test(file))
    .flatMap(file => read(file).split('\n').map((line, i) => (opensPage(line) ? file + ':' + (i + 1) : null)).filter(Boolean))

  assert.deepStrictEqual(hits, [])
})

test('create-pr prints the PR link, and work-issue ends with every link', () => {
  assert.doesNotMatch(read('create-pr', 'SKILL.md'), /Bash\(open:/)
  assert.match(read('create-pr', 'SKILL.md'), /echo "\$PR_URL"\n```\n\nPrint the link and never open it in a browser/)
  assert.match(read('work-issue', 'SKILL.md'), /End the run with the full link of every PR it opened/)
})
