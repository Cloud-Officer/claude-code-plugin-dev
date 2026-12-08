'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { after, describe, it } = require('node:test')

const ROOT = path.join(__dirname, '..')
const COPIED = ['.claude-plugin', '.mcp.json', 'README.md', 'agents', 'docs', 'hooks', 'scripts', 'skills']
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-consistency-'))

after(() => fs.rmSync(tmp, { recursive: true, force: true }))

function fixture(name, edit = () => {}, editAgent = text => text, editSkills = {}) {
  const dir = path.join(tmp, name)

  for (const entry of COPIED) fs.cpSync(path.join(ROOT, entry), path.join(dir, entry), { recursive: true })

  const manifests = path.join(dir, '.claude-plugin')
  const plugin = JSON.parse(fs.readFileSync(path.join(manifests, 'plugin.json'), 'utf8'))
  const marketplace = JSON.parse(fs.readFileSync(path.join(manifests, 'marketplace.json'), 'utf8'))

  edit(plugin, marketplace.plugins.find(entry => entry.name === plugin.name))
  const agentFile = path.join(dir, 'agents', 'context-researcher.md')
  fs.writeFileSync(agentFile, editAgent(fs.readFileSync(agentFile, 'utf8')))
  for (const [skill, editSkill] of Object.entries(editSkills)) {
    const skillFile = path.join(dir, 'skills', skill, 'SKILL.md')
    fs.writeFileSync(skillFile, editSkill(fs.readFileSync(skillFile, 'utf8')))
  }
  fs.writeFileSync(path.join(manifests, 'plugin.json'), JSON.stringify(plugin, null, 2))
  fs.writeFileSync(path.join(manifests, 'marketplace.json'), JSON.stringify(marketplace, null, 2))

  return spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-repo-consistency.js')], { encoding: 'utf8' })
}

describe('check-repo-consistency.js plugin version', () => {
  it('passes when neither manifest pins a version', () => {
    const result = fixture('clean')

    assert.equal(result.status, 0, result.stderr)
  })

  it('fails when plugin.json pins a version, even one marketplace.json matches', () => {
    const result = fixture('both', (plugin, entry) => {
      plugin.version = '1.0.0'
      entry.version = '1.0.0'
    })

    assert.equal(result.status, 1)
    assert.match(result.stderr, /plugin\.json pins version "1\.0\.0"/)
    assert.match(result.stderr, /marketplace\.json pins plugin version "1\.0\.0"/)
  })

  it('fails when only the marketplace entry pins a version', () => {
    const result = fixture('entry', (plugin, entry) => {
      entry.version = '2.0.0'
    })

    assert.equal(result.status, 1)
    assert.match(result.stderr, /marketplace\.json pins plugin version "2\.0\.0"/)
    assert.doesNotMatch(result.stderr, /plugin\.json pins version/)
  })
})

describe('check-repo-consistency.js agents', () => {
  it('fails when a read-only agent is granted a write tool', () => {
    const result = fixture('agent-write', () => {}, text => text.replace('tools: Read,', 'tools: Read, Write, mcp__atlassian__editJiraIssue,'))

    assert.equal(result.status, 1)
    assert.match(result.stderr, /granted write tool Write/)
    assert.match(result.stderr, /granted write tool mcp__atlassian__editJiraIssue/)
  })

  it('fails when an agent uses an MCP wildcard', () => {
    const result = fixture('agent-wildcard', () => {}, text => text.replace('tools: Read,', 'tools: Read, mcp__atlassian__*,'))

    assert.equal(result.status, 1)
    assert.match(result.stderr, /tool wildcard mcp__atlassian__\* would grant write tools too/)
  })

  it('fails when an agent has no tools list', () => {
    const result = fixture('agent-no-tools', () => {}, text => text.replace(/^tools: .*\n/m, ''))

    assert.equal(result.status, 1)
    assert.match(result.stderr, /frontmatter tools is missing/)
  })
})

function grant(...tools) {
  return { aws: text => text.replace('allowed-tools: ', 'allowed-tools: ' + tools.join(', ') + ', ') }
}

describe('check-repo-consistency.js wildcard utility grants', () => {
  for (const tool of ['Bash(xargs:*)', 'Bash(xargs -P 8:*)', 'Bash(env:*)', 'Bash(env FOO=1:*)', 'Bash(timeout -k 10 300:*)', 'Bash(gtimeout *)']) {
    it('fails when a skill grants the exec wrapper ' + tool, () => {
      const result = fixture('wrapper-' + tool.replace(/\W+/g, '-'), () => {}, text => text, grant(tool))

      assert.equal(result.status, 1)
      assert.ok(result.stderr.includes('skills/aws/SKILL.md: allowed-tools grants ' + tool + ' — '), result.stderr)
      assert.match(result.stderr, /would run any command/)
    })
  }

  for (const tool of ['Bash(rm:*)', 'Bash(rm -f /tmp/*)', 'Bash(sed:*)', "Bash(sed 's/a/b/':*)"]) {
    it('fails when a skill grants ' + tool + ' by wildcard', () => {
      const result = fixture('exact-' + tool.replace(/\W+/g, '-'), () => {}, text => text, grant(tool))

      assert.equal(result.status, 1)
      assert.ok(result.stderr.includes('grants ' + tool + ' — grant ' + /^Bash\(([a-z]+)/.exec(tool)[1] + ' only as one exact command'), result.stderr)
    })
  }

  for (const tool of ['Bash(find:*)', 'Bash(find -L:*)', 'Bash(awk:*)', "Bash(awk -F'\\t':*)"]) {
    it('fails when a skill grants the unscoped ' + tool, () => {
      const result = fixture('scripted-' + tool.replace(/\W+/g, '-'), () => {}, text => text, grant(tool))

      assert.equal(result.status, 1)
      assert.ok(result.stderr.includes('grants ' + tool + ' — '), result.stderr)
      assert.match(result.stderr, /scope it to the documented invocation/)
    })
  }

  it('passes exact rm and sed grants and wrappers or scripts scoped to a fixed command', () => {
    const result = fixture('scoped', () => {}, text => text, grant('Bash(rm -f docs/code-review.md)', "Bash(sed 's@^a@@')", 'Bash(env)', 'Bash(env LC_ALL=C sort:*)', 'Bash(timeout -k 10 300 npm:*)', 'Bash(xargs -n1 grep:*)', 'Bash(find . -name:*)', "Bash(awk '{printf \"%s\",$0}':*)"))

    assert.equal(result.status, 0, result.stderr)
  })

  it('does not split a grant on a comma inside its parentheses', () => {
    const result = fixture('comma', () => {}, text => text, grant('Bash(env A=1,B=2:*)'))

    assert.equal(result.status, 1)
    assert.ok(result.stderr.includes('grants Bash(env A=1,B=2:*) — '), result.stderr)
  })

  it('fails when an agent grants a wildcard exec wrapper', () => {
    const result = fixture('agent-xargs', () => {}, text => text.replace('tools: Read,', 'tools: Read, Bash(xargs:*),'))

    assert.equal(result.status, 1)
    assert.match(result.stderr, /agents\/context-researcher\.md: tools grants Bash\(xargs:\*\)/)
  })
})

function describeAs(description) {
  return { aws: text => text.replace(/^description: .*$/m, () => 'description: ' + description) }
}

describe('check-repo-consistency.js skill description length', () => {
  it('fails when a skill description is longer than 1024 characters', () => {
    const result = fixture('description-1025', () => {}, text => text, describeAs('a'.repeat(1025)))

    assert.equal(result.status, 1)
    assert.ok(result.stderr.includes('skills/aws/SKILL.md: frontmatter description is 1025 characters, over the 1024 limit'), result.stderr)
  })

  it('passes a skill description of exactly 1024 characters', () => {
    const result = fixture('description-1024', () => {}, text => text, describeAs('a'.repeat(1024)))

    assert.equal(result.status, 0, result.stderr)
  })

  it('measures the description after removing its YAML quotes', () => {
    const result = fixture('description-quoted', () => {}, text => text, describeAs('"' + 'a'.repeat(1024) + '"'))

    assert.equal(result.status, 0, result.stderr)
  })
})
