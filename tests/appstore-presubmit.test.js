'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { describe, it } = require('node:test')

const root = path.join(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8')

const skill = read('skills', 'appstore', 'SKILL.md')
const rules = read('skills', 'appstore', 'references', 'ios-submission-rules.md')
const gate = read('skills', 'appstore', 'references', 'phased-release-gate.md')
const crashlytics = read('skills', 'crashlytics', 'SKILL.md')

const section = (text, heading) => {
  const start = text.indexOf(`\n${heading}\n`)
  assert.notEqual(start, -1, `missing section ${heading}`)
  const rest = text.slice(start + heading.length + 2)
  const end = rest.search(/^#{1,2} /m)
  return end === -1 ? rest : rest.slice(0, end)
}

const allowedTools = (text) => {
  const frontmatter = text.split(/^---\s*$/m)[1] ?? ''
  const line = frontmatter.split('\n').find((l) => l.startsWith('allowed-tools:'))
  return line.slice('allowed-tools:'.length).split(',').map((t) => t.trim())
}

const parseThresholds = (text) => {
  const block = /```gate-thresholds\n([\s\S]*?)```/.exec(text)
  if (!block) return null
  return Object.fromEntries(block[1].trim().split('\n').map((line) => {
    const [key, value] = line.split(':').map((part) => part.trim())
    return [key, Number(value)]
  }))
}

const presubmit = section(skill, '## Pre-submission check')
const gateSection = section(skill, '## Phased-release gate')

describe('appstore pre-submission check', () => {
  it('reads the rules reference through the plugin root and the file exists', () => {
    assert.match(presubmit, /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/appstore\/references\/ios-submission-rules\.md/)
    assert.ok(fs.existsSync(path.join(root, 'skills', 'appstore', 'references', 'ios-submission-rules.md')))
  })

  it('lists all five required-reason categories, each with reason codes', () => {
    for (const category of ['FileTimestamp', 'SystemBootTime', 'DiskSpace', 'ActiveKeyboards', 'UserDefaults']) {
      const heading = rules.split('\n').find((line) => line.startsWith('### ') && line.includes(`NSPrivacyAccessedAPICategory${category}`))
      assert.ok(heading, category)
      assert.match(section(rules, heading), /^\| `[0-9A-F]{4}\.1` \|/m, category)
    }
  })

  it('marks exactly the SDK-only reason codes', () => {
    const sdkOnly = [...rules.matchAll(/\| `([0-9A-F]{4}\.1)` \| \*\*SDK only\.\*\*/g)].map((m) => m[1]).sort()
    assert.deepEqual(sdkOnly, ['0A2A.1', 'C56D.1'])
  })

  it('cites an Apple page for every rules section and carries a checked-on date', () => {
    assert.match(rules, /^Checked on: \d{4}-\d{2}-\d{2}$/m)
    for (const heading of ['## Required-reason APIs', '## Third-party SDKs that must ship their own manifest', '## Purpose strings', '## Tracking', '## Upload SDK minimum', '## Listing limits']) {
      assert.match(section(rules, heading), /^Source: \[.+\]\(https:\/\/developer\.apple\.com\//m, heading)
    }
  })

  it('states the listing limits per field', () => {
    const limits = Object.fromEntries([...section(rules, '## Listing limits').matchAll(/^\| ([A-Z][a-z ]+) \| (\d+) \| ([a-z]+)/gm)].map((m) => [m[1], `${m[2]} ${m[3]}`]))
    assert.deepEqual(limits, {
      Name: '30 characters',
      Subtitle: '30 characters',
      Keywords: '100 bytes',
      'Promotional text': '170 characters',
      Description: '4000 characters',
    })
  })

  it('never picks a reason code to make the check pass and asks the user instead', () => {
    assert.match(presubmit, /Never pick a reason code to make the check pass/)
    assert.match(presubmit, /ask\s+the user what the code does/)
  })

  it('checks purpose strings in Info.plist and in INFOPLIST_KEY_ build settings', () => {
    assert.match(presubmit, /`Info\.plist` or set as `INFOPLIST_KEY_<key>`/)
    assert.match(rules, /`INFOPLIST_KEY_<key>` build setting/)
  })

  it('reports an unreadable plist as not checked, never as passing', () => {
    assert.match(presubmit, /\*\*not checked\*\*, never as passing/)
  })

  it('grants what the check runs, with xcodebuild scoped to -showBuildSettings', () => {
    const tools = allowedTools(skill)
    for (const tool of ['Read', 'Grep', 'Glob', 'Skill', 'Bash(plutil -convert json -o -:*)', 'Bash(xcodebuild -showBuildSettings:*)', 'mcp__xcode__GetTargetBuildSettings', 'mcp__plugin_co-dev_xcode__GetTargetBuildSettings']) {
      assert.ok(tools.includes(tool), tool)
    }
    assert.match(presubmit, /`xcodebuild -showBuildSettings -json /)
    assert.match(presubmit, /plutil -convert json -o - "\$FILE"/)
  })

  it('never types a plist path into a command', () => {
    assert.match(presubmit.replace(/\s+/g, ' '), /Set `FILE` by `find` pattern only, never by typing a path found in the project/)
    assert.doesNotMatch(presubmit, /plutil [^\n`]*<file>/)
  })

  it('reads every privacy manifest when folder names hold spaces, quotes or shell syntax', () => {
    const block = [...presubmit.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).find((code) => code.includes('plutil'))
    assert.ok(block, 'no plutil block')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plist-'))
    try {
      const bin = path.join(tmp, 'bin')
      const project = path.join(tmp, 'project')
      fs.mkdirSync(bin)
      fs.writeFileSync(path.join(bin, 'plutil'), '#!/bin/sh\n[ -f "$5" ] && [ $# -eq 5 ] && echo "read:$5"\n', { mode: 0o755 })
      const folders = ['App', 'My SDK', '$(touch pwned)', ';touch pwned;', "it's", '`touch pwned`']
      for (const folder of folders) {
        fs.mkdirSync(path.join(project, folder), { recursive: true })
        fs.writeFileSync(path.join(project, folder, 'PrivacyInfo.xcprivacy'), '')
      }
      const out = execFileSync('bash', ['-c', block], { cwd: project, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
      const seen = out.split('\n').filter((line) => line.startsWith('read:')).sort()
      assert.deepEqual(seen, folders.map((folder) => `read:./${folder}/PrivacyInfo.xcprivacy`).sort())
      assert.deepEqual(fs.readdirSync(project).sort(), [...folders].sort())
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('appstore phased-release gate', () => {
  it('reads the gate reference through the plugin root and the file exists', () => {
    assert.match(gateSection, /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/appstore\/references\/phased-release-gate\.md/)
    assert.ok(fs.existsSync(path.join(root, 'skills', 'appstore', 'references', 'phased-release-gate.md')))
  })

  it('answers PROCEED, HOLD or HALT from counts, never rates', () => {
    for (const verdict of ['PROCEED', 'HOLD', 'HALT']) assert.match(gate, new RegExp(`\\*\\*${verdict}\\*\\*`))
    assert.match(gateSection, /Work from counts \(users and crashed users per version\), never from rates/)
  })

  it('holds without a user count and never estimates one', () => {
    assert.match(gateSection, /\*\*No user count → HOLD\.\*\*/)
    assert.match(gateSection, /Never estimate a user count/)
    assert.match(gate, /^1\. No user count for either version → \*\*HOLD\*\*/m)
  })

  it('keeps pausing behind confirmation and says iOS cannot roll back', () => {
    assert.match(gateSection, /pausing is a state change, so the confirmation rule\s+applies/)
    assert.match(gateSection, /iOS cannot roll back/)
  })

  it('applies the decision rules in a fixed order', () => {
    const order = [...gate.matchAll(/^\d\. .*?\*\*(PROCEED|HOLD|HALT)\*\*/gms)].map((m) => m[1])
    assert.deepEqual(order, ['HOLD', 'HOLD', 'HOLD', 'PROCEED', 'HALT', 'HOLD'])
  })

  it('fixes the thresholds, with z_critical matching the one-sided alpha', () => {
    const t = parseThresholds(gate)
    assert.deepEqual(t, {
      min_users_per_version: 1000,
      min_crashed_users_total: 10,
      alpha_one_sided: 0.05,
      z_critical: 1.645,
      min_regression: 0.001,
      max_unmatched_share: 0.05,
    })
  })

  it('agrees with every other skill reference that declares gate thresholds', () => {
    const mine = parseThresholds(gate)
    const skillsDir = path.join(root, 'skills')
    for (const dir of fs.readdirSync(skillsDir)) {
      const refs = path.join(skillsDir, dir, 'references')
      if (!fs.existsSync(refs)) continue
      for (const file of fs.readdirSync(refs).filter((f) => f.endsWith('.md'))) {
        const theirs = parseThresholds(fs.readFileSync(path.join(refs, file), 'utf8'))
        if (theirs) assert.deepEqual(theirs, mine, `skills/${dir}/references/${file}`)
      }
    }
  })

  it('takes users per version from the crashlytics sessions export query', () => {
    assert.match(gateSection, /"Users and crashed users by version" query/)
    assert.match(crashlytics, /^### Users and crashed users by version \(needs the sessions export\)$/m)
    for (const name of ['BQ_SESSIONS_DATASET', 'BQ_SESSIONS_ANDROID_TABLE', 'BQ_SESSIONS_IOS_TABLE', 'BQ_SESSIONS_TVOS_TABLE']) {
      assert.match(crashlytics, new RegExp(`^echo "${name}=\\$${name}"$`, 'm'), name)
    }
  })

  it('counts users and crashed users in one identity space and binds every value', () => {
    const query = section(crashlytics, '### Users and crashed users by version (needs the sessions export)')
    assert.match(query, /COUNT\(DISTINCT instance_id\) AS users/)
    assert.match(query, /COUNT\(DISTINCT s\.instance_id\) AS crashed_users/)
    assert.match(query, /ON s\.session_id = c\.firebase_session_id/)
    assert.match(query, /c\.error_type = 'FATAL'/)
    assert.match(query, /IN \(@new_version, @previous_version\)/)
    assert.doesNotMatch(query, /'\d+\.\d+/)
  })
})
