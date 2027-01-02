'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'appstore', 'SKILL.md'), 'utf8')
const rule = skill.split('\n').find((line) => line.startsWith('- **Validate '))
const commands = skill.match(/xcodebuild -showBuildSettings -json [^`]*/g)

describe('appstore values in shell commands', () => {
  it('passes the project, workspace and scheme as quoted variables', () => {
    assert.deepEqual(commands, ['xcodebuild -showBuildSettings -json -project "$PROJECT" -scheme "$SCHEME"'])
    assert.ok(skill.includes('`-workspace "$WORKSPACE"`'))
    assert.doesNotMatch(skill, /-(project|workspace|scheme) </)
  })

  it('validates every value, naming projects, workspaces, schemes and paths', () => {
    assert.match(rule, /Validate every value before it reaches a shell command/)
    assert.match(rule, /paths, and project, workspace and scheme names/)
  })

  it('refuses quotes, backticks, $, backslashes, newlines and a leading hyphen', () => {
    const refused = rule.match(/Refuse any value that holds ([^.]*)\./)
    assert.ok(refused, 'no refusal list in the rule')
    for (const part of ['a single or double quote', 'a backtick', '`$`', 'a backslash', 'a newline', 'starts with `-`']) assert.ok(refused[1].includes(part), part)
  })

  it('keeps the stricter ID, app ID and branch patterns', () => {
    for (const pattern of ['`^[0-9A-Fa-f-]{36}$`', '`^[0-9]+$`', '`^[A-Za-z0-9._/-]+$`']) assert.ok(rule.includes(pattern), pattern)
  })

  it('assigns in single quotes and leaves heredoc text out of the rule', () => {
    assert.match(rule, /shell variable in single quotes, in the same Bash call/)
    assert.match(rule, /stdin through a quoted heredoc is not part of the command/)
  })

  for (const scheme of ['My App', 'App; id', 'App|id & id', 'App (Beta)*', 'Ünï']) {
    it(`keeps the accepted scheme ${JSON.stringify(scheme)} one argument`, () => {
      const script = `xcodebuild() { printf '%s\\n' "$@"; }; PROJECT='My App.xcodeproj'; SCHEME='${scheme}'; ${commands[0]}`
      const out = spawnSync('sh', ['-c', script], { encoding: 'utf8' })
      assert.deepEqual(out.stdout.trimEnd().split('\n'), ['-showBuildSettings', '-json', '-project', 'My App.xcodeproj', '-scheme', scheme])
    })
  }
})
