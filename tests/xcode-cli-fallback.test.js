'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')
const { decide } = require('../hooks/run-guard.js')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'xcode', 'SKILL.md'), 'utf8')
const block = skill.split('## CLI fallback (`xcodebuild`)')[1].match(/```bash\n([\s\S]*?)```/)[1]
const lineFor = (action) => block.split('\n').find((l) => l.includes(`xcodebuild ${action} `))
const denial = (command) =>
  decide({ tool_name: 'Bash', tool_input: { command } }, { env: {}, timeoutAvailable: true })?.hookSpecificOutput?.permissionDecisionReason ?? null

describe('xcode CLI fallback commands', () => {
  for (const action of ['build', 'test']) {
    it(`shows a ${action} command the run guard allows`, () => {
      assert.ok(lineFor(action), `no xcodebuild ${action} line in the fallback block`)
      assert.equal(denial(lineFor(action)), null)
    })

    it(`keeps the exit code and the log of the ${action} command`, () => {
      assert.match(lineFor(action), /^LOG=\$\(mktemp\); timeout -k 10 900 xcodebuild .* > "\$LOG" 2>&1; echo "rc=\$\? log=\$LOG"; tail -20 "\$LOG"$/)
    })
  }

  it('is allowed when the whole block runs as one command', () => {
    assert.equal(denial(block), null)
  })

  it('still has the guard deny an unbounded build', () => {
    assert.match(denial('xcodebuild build -scheme "$SCHEME"'), /no hard time limit/)
  })
})
