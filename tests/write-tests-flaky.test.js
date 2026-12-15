'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')
const { problems, runners } = require('../hooks/run-guard.js')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'write-tests', 'SKILL.md'), 'utf8')
const description = skill.match(/^description: (.+)$/m)[1]
const section = skill.slice(skill.indexOf('## Flaky-test mode'), skill.indexOf('## Step 6:'))
const whenToUse = skill.slice(skill.indexOf('## When to Use'), skill.indexOf('## Core principle'))
const stepFive = skill.slice(skill.indexOf('## Step 5:'), skill.indexOf('## Flaky-test mode'))
const report = skill.slice(skill.indexOf('## Step 7:'), skill.indexOf('## Integration with co-dev'))
const rules = skill.slice(skill.indexOf('## Important Rules'))
const workflowBlock = skill.slice(skill.indexOf('## For workflow authors'), skill.indexOf('## Important Rules'))

const tableRows = section.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---'))
const commandRows = tableRows.filter((l) => /^\| (RSpec|Minitest|pytest|unittest|Jest|Vitest|Playwright|XCTest|Gradle|Go|Cargo|\.NET)\b/.test(l))
const commands = commandRows.flatMap((l) => [...l.matchAll(/`((?:bundle|pytest|python|npx|xcodebuild|\.\/gradlew|go|cargo|dotnet) [^`]+)`/g)].map((m) => m[1]))
const BUILD = /^(xcodebuild|\.\/gradlew|cargo|swift) /
const stepFiveForm = (cmd) => `LOG=$(mktemp); timeout -k 10 ${BUILD.test(cmd) ? 900 : 300} ${cmd} > "$LOG" 2>&1; echo "rc=$? log=$LOG"; tail -20 "$LOG"`

describe('write-tests flaky-test mode', () => {
  it('triggers on flaky-test requests', () => {
    assert.match(description, /flaky/)
    assert.match(whenToUse, /flaky/)
  })

  it('classifies the cause into the four classes before changing anything', () => {
    assert.match(section, /Classify the cause before changing anything/)
    for (const cls of ['Timing', 'Isolation', 'Environment', 'Infrastructure']) {
      assert.match(section, new RegExp(`\\| \\*\\*${cls}\\*\\* \\|`), `no row for ${cls}`)
    }
  })

  it('requires 10 consecutive passes in random order where supported', () => {
    assert.match(section, /10 consecutive passes/)
    assert.match(section, /random order where the framework\s+supports it/)
    assert.match(section, /failure resets the count to zero/)
  })

  it('gives a repeat or order command for every framework the issue names', () => {
    for (const fw of ['RSpec', 'pytest', 'Jest', 'Playwright', 'XCTest', 'Gradle']) {
      assert.ok(commandRows.some((l) => l.startsWith(`| ${fw}`)), `no row for ${fw}`)
    }
    for (const flag of ['--seed', '--bisect', '--count=10', '-p randomly', '--runInBand', '--repeat-each=10', '-test-iterations 10', '--rerun', '-shuffle=on']) {
      assert.ok(commands.some((c) => c.includes(flag)), `no documented command uses ${flag}`)
    }
  })

  it('never installs a repeat plugin', () => {
    assert.match(section, /only when the repo already depends on it — never install one/)
  })

  it('refuses retries, longer timeouts and skips unless the user accepts one and an issue is opened', () => {
    const masks = section.slice(section.indexOf('**These are not fixes:**'))
    for (const mask of [/retry/, /raising a timeout/, /`sleep`/, /skipping/]) assert.match(masks, mask)
    assert.match(masks, /only when the user explicitly accepts it/)
    assert.match(masks, /open an issue/)
    assert.match(masks, /Never change CI retry configuration/)
  })

  it('never documents a retry option as a way to run the tests', () => {
    for (const cmd of commands) {
      assert.doesNotMatch(cmd, /retry-tests-on-failure|--retries=(?!0\b)\d|--retry\b/, cmd)
    }
  })

  it('names flaky repeat runs as the one exception to running again only after a change', () => {
    assert.match(stepFive, /run again only after a file changed — the one exception is the deliberate repeat runs of \[Flaky-test mode\]/)
  })

  it('reports the cause, the reproduction and the 10 passes', () => {
    assert.match(report, /\*\*Flaky fix\*\*.*cause class.*seed that reproduced it.*10 consecutive passes/)
  })

  it('has an Important Rule against masking a flaky test', () => {
    assert.match(rules, /\*\*A flaky test is fixed at its cause, not masked\.\*\*.*10 consecutive passes.*explicitly accepts it as temporary and an issue is opened/)
  })

  it('leaves the shared workflow-authors block without flaky rules', () => {
    assert.doesNotMatch(workflowBlock, /flaky/i)
  })

  it('documents only commands the run guard accepts in the Step 5 form', () => {
    assert.ok(commands.length >= 12, `only ${commands.length} commands found`)
    for (const cmd of commands) {
      const wrapped = stepFiveForm(cmd)
      assert.ok(runners(wrapped).length > 0, `run guard does not see a test run in: ${cmd}`)
      assert.deepEqual(problems(wrapped).problems, [], wrapped)
    }
  })

  it('quotes xcodebuild values in single quotes', () => {
    const xcode = commands.find((c) => c.startsWith('xcodebuild'))
    for (const flag of ['-scheme', '-destination', '-only-testing:']) {
      assert.match(xcode, new RegExp(`${flag}\\s?'<[a-z ]+>'`))
    }
    assert.doesNotMatch(xcode, /"/)
  })
})
