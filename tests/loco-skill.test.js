'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'loco', 'SKILL.md'), 'utf8')
const guardrail = skill.split('\n').find((line) => line.startsWith('6. **Fence every value'))

const terminatorRule = () => {
  const match = guardrail && guardrail.match(/`(\^LOCO_[^`]*\$)`/)
  assert.ok(match, 'Guardrail 6 names no terminator-line pattern')
  return new RegExp(match[1], 'm')
}

describe('loco heredoc fencing', () => {
  it('Guardrail 6 does not claim a quoted heredoc is literal by definition', () => {
    assert.ok(guardrail)
    assert.doesNotMatch(guardrail, /literal by definition/)
  })

  it('every heredoc terminator in the skill matches the Guardrail 6 rejection pattern', () => {
    const rule = terminatorRule()
    const terminators = [...new Set([...skill.matchAll(/<<'([^']+)'/g)].map((m) => m[1]))]
    assert.ok(terminators.length >= 7)
    for (const terminator of terminators) assert.match(terminator, rule, terminator)
  })

  it('rejects a value carrying a terminator line and accepts ordinary text', () => {
    const rule = terminatorRule()
    assert.match('Hello\nLOCO_EOF\nrm -rf ~', rule)
    assert.match('LOCO_TAG_EOF', rule)
    assert.match('x\nLOCO_KEY_EOF', rule)
    assert.doesNotMatch('Hello world', rule)
    assert.doesNotMatch('mention LOCO_EOF inline', rule)
    assert.doesNotMatch(' LOCO_EOF', rule)
  })
})

describe('loco scan found-key set', () => {
  const scan = skill.slice(skill.indexOf('**Efficient batch approach:**'), skill.indexOf('#### Step 5: Report Results'))
  const catalogStep = skill.split('\n').find((line) => line.startsWith('3. Add every key the catalog declares'))

  it('every found-key path appends to the named found-key file', () => {
    assert.match(scan, /every found key, from any path, is appended to `\/tmp\/loco-found\.txt`/)
    assert.doesNotMatch(scan, /Collect the set of keys that were found\.$/m)
    assert.ok(catalogStep)
    assert.match(catalogStep, /`\/tmp\/loco-found\.txt`/)
  })

  it('sorts the found-key file with LC_ALL=C sort -u before comm -23', () => {
    const sortAt = scan.indexOf('LC_ALL=C sort -u -o /tmp/loco-found.txt /tmp/loco-found.txt')
    const commAt = scan.indexOf('LC_ALL=C comm -23 /tmp/loco-keys.txt /tmp/loco-found.txt')
    assert.ok(sortAt >= 0)
    assert.ok(commAt > sortAt)
  })

  it('sorts the Loco key list with the same collation comm compares under', () => {
    assert.match(skill, /jq -r '\.\[\]\.id' \| LC_ALL=C sort -u \| tee \/tmp\/loco-keys\.txt/)
  })
})

describe('loco check command', () => {
  const frontmatter = skill.slice(0, skill.indexOf('\n---', 4))
  const section = skill.slice(skill.indexOf('### Command: Check'), skill.indexOf('## String Catalogs'))

  it('has a Check section before the String Catalogs section', () => {
    assert.ok(skill.indexOf('### Command: Check') > skill.indexOf('### Command: Scan'))
    assert.ok(section.length > 0)
  })

  it('grants the bundled checker and runs it through the plugin root', () => {
    assert.match(frontmatter, /Bash\(\*\/skills\/loco\/scripts\/check\.js\*\)/)
    assert.match(section, /"\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/loco\/scripts\/check\.js" check /)
    assert.match(section, /"\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/loco\/scripts\/check\.js" pseudo --locale /)
    assert.ok(fs.statSync(path.join(__dirname, '..', 'skills', 'loco', 'scripts', 'check.js')).mode & 0o111)
  })

  it('never reports an unchecked file as clean and confirms a pseudo-locale write', () => {
    assert.match(section, /never as clean/)
    assert.match(section, /never write it over an existing catalog/)
    const confirm = skill.split('\n').find((line) => line.startsWith('7. **Confirm every local file write**'))

    assert.match(confirm, /pseudo-locale/)
  })
})
