'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skillsDir = path.join(__dirname, '..', 'skills')
const WRAPPERS = ['env', 'timeout', 'gtimeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'exec', 'sudo']

const CREDENTIAL_SKILLS = ['loco', 'ongage', 'sendgrid', 'testrail', 'twilio']

const skills = fs.readdirSync(skillsDir)
  .map((dir) => [dir, path.join(skillsDir, dir, 'SKILL.md')])
  .filter(([, file]) => fs.existsSync(file))
  .map(([dir, file]) => [dir, fs.readFileSync(file, 'utf8')])

const allowedTools = (text) => {
  const frontmatter = text.split(/^---\s*$/m)[1] ?? ''
  const line = frontmatter.split('\n').find((l) => l.startsWith('allowed-tools:'))
  return line ? line.slice('allowed-tools:'.length).split(',').map((t) => t.trim()).filter(Boolean) : []
}

const bareWrapperGrant = (tool) => {
  const m = /^Bash\((.*)\)$/.exec(tool)
  if (!m) return false
  const rule = m[1].trim()
  return WRAPPERS.some((w) => rule === w || rule === `${w}:*` || rule === `${w} *` || rule === `${w}*`)
}

describe('skill Bash grants', () => {
  for (const [dir, text] of skills) {
    const tools = allowedTools(text)

    it(`skills/${dir} grants no command-running wrapper without the command it wraps`, () => {
      assert.deepEqual(tools.filter(bareWrapperGrant), [])
    })

  }

  it('grants printenv to every skill that checks its credentials with it', () => {
    for (const [dir, text] of skills.filter(([d]) => CREDENTIAL_SKILLS.includes(d))) {
      assert.match(text, /^printenv /m, `skills/${dir} does not check its credentials with printenv`)
      assert.ok(allowedTools(text).includes('Bash(printenv:*)'), `skills/${dir} does not grant Bash(printenv:*)`)
    }
  })

  it('flags every bare wrapper spelling', () => {
    for (const tool of ['Bash(env:*)', 'Bash(timeout:*)', 'Bash(gtimeout *)', 'Bash(nohup)', 'Bash(sudo*)']) assert.ok(bareWrapperGrant(tool), tool)
  })

  it('allows a wrapper scoped to the command it runs', () => {
    for (const tool of ['Bash(timeout -k 10 900 xcodebuild:*)', 'Bash(command -v xcodebuild:*)', 'Bash(printenv:*)', 'Bash(envsubst:*)', 'Read']) assert.equal(bareWrapperGrant(tool), false, tool)
  })

  it('checks presence of credentials with printenv instead of env', () => {
    for (const [dir, text] of skills) {
      assert.doesNotMatch(text, /(^|[\s|;&(`])env (\||LC_ALL=)/m, `skills/${dir} still runs env`)
    }
  })
})
