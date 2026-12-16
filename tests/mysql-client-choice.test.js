'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skillsDir = path.join(__dirname, '..', 'skills')
const CLIENTS = [
  '/opt/homebrew/opt/mysql@8.4/bin/mysql',
  '/opt/homebrew/opt/mysql-client@8.4/bin/mysql',
  '/usr/local/opt/mysql@8.4/bin/mysql',
  '/usr/local/opt/mysql-client@8.4/bin/mysql',
]

const allowedTools = (text) => {
  const frontmatter = text.split(/^---\s*$/m)[1] ?? ''
  const line = frontmatter.split('\n').find((l) => l.startsWith('allowed-tools:'))
  return line ? line.slice('allowed-tools:'.length).split(',').map((t) => t.trim()).filter(Boolean) : []
}

describe('mysql client choice', () => {
  for (const skill of ['query-db', 'analyze-db']) {
    const text = fs.readFileSync(path.join(skillsDir, skill, 'SKILL.md'), 'utf8')

    it(`skills/${skill} probes for an 8.4 client that still speaks mysql_native_password`, () => {
      assert.ok(text.includes(`ls -1 ${CLIENTS.join(' ')} 2>/dev/null`), 'probe command missing')
      assert.match(text, /mysql_native_password/)
      assert.match(text, /brew install mysql@8\.4/)
    })

    it(`skills/${skill} grants every client path the probe can choose`, () => {
      const tools = allowedTools(text)
      for (const client of CLIENTS) assert.ok(tools.includes(`Bash(${client}:*)`), `missing grant for ${client}`)
      assert.ok(tools.includes('Bash(ls:*)'))
    })
  }
})
