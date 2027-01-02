'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const dir = path.join(__dirname, '..', 'skills', 'playstore')
const skill = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')
const rules = fs.readFileSync(path.join(dir, 'references', 'play-release-rules.md'), 'utf8')
const flat = (text) => text.replace(/\s+/g, ' ')
const workflow = (heading) => {
  const start = skill.indexOf(`\n### ${heading}\n`)
  assert.notEqual(start, -1, `no "${heading}" workflow`)
  return skill.slice(start + 1).split(/\n##+ (?!#)/)[0]
}
const ruleSection = (heading) => rules.split(`\n## ${heading}\n`)[1].split('\n## ')[0]
const tableRows = (text) => text.split('\n').filter((line, i, lines) => line.startsWith('| ') && !line.startsWith('| ---') && !(lines[i + 1] || '').startsWith('| ---'))
const allowedTools = skill.split(/^---\s*$/m)[1].split('\n').find((l) => l.startsWith('allowed-tools:')).slice('allowed-tools:'.length).split(',').map((t) => t.trim())

describe('playstore skill workflows', () => {
  it('has the pre-submission check, listing limits and staged-rollout gate workflows', () => {
    for (const heading of ['Pre-submission check (Android project)', 'Listing field limits', 'Staged-rollout gate']) workflow(heading)
  })

  it('points every new workflow at a rules file that exists', () => {
    assert.match(skill, /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/playstore\/references\/play-release-rules\.md/)
    assert.match(rules, /^As of \*\*\d{4}-\d{2}-\d{2}\*\*/m)
  })
})

describe('playstore pre-submission check', () => {
  const check = flat(workflow('Pre-submission check (Android project)'))

  it('covers every check the issue lists', () => {
    for (const needle of ['targetSdk', 'libs.versions.toml', 'variables.gradle', 'merged_manifest', 'android:debuggable="true"', 'android:exported', '<intent-filter>', '16 KB', 'llvm-readelf -lW', 'zipalign -v -c -P 16 4']) {
      assert.ok(check.includes(needle), `check does not mention ${needle}`)
    }
  })

  it('reports an unresolved targetSdk or a missing tool instead of guessing or passing', () => {
    assert.match(check, /not determinable/)
    assert.match(check, /never guess/)
    assert.match(check, /reported as \*\*not run\*\* with the reason, never as a pass/)
  })

  it('applies the zip alignment check to APKs only', () => {
    assert.match(check, /An AAB skips this step/)
  })

  it('escapes embedded single quotes in every path the 16 KB step puts into a command', () => {
    const step = check.slice(check.indexOf('7. **16 KB page size.**'), check.indexOf('8. **Report**'))
    const rule = "write every path substituted into a command in this step single-quoted, with each embedded single quote written `'\\''`"
    assert.ok(step.includes(rule), 'the escaping rule is missing')
    assert.ok(step.indexOf(rule) < step.indexOf('unzip -q -o'), 'the rule comes after the first command it covers')
    const commands = [...step.matchAll(/`([^`]*<(?:file|artefact)>[^`]*)`/g)].map((m) => m[1])
    assert.equal(commands.length, 5)
    for (const command of commands) assert.match(command, /'<(file|artefact)>'/, command)
  })

  it('never edits the project', () => {
    assert.match(check, /never edits the project/)
  })
})

describe('playstore listing field limits', () => {
  it('uses the 30 / 80 / 4000 character limits in the skill and the rules file', () => {
    assert.match(flat(workflow('Listing field limits')), /title 30, short description 80, full description 4000/)
    const limits = ruleSection('Store listing limits')
    assert.match(limits, /\| App name \(title\) \| 30 \|/)
    assert.match(limits, /\| Short description \| 80 \|/)
    assert.match(limits, /\| Full description \| 4000 \|/)
  })

  it('counts characters, not bytes', () => {
    assert.match(workflow('Listing field limits'), /Count the characters \(not bytes\)/)
  })
})

describe('playstore staged-rollout gate', () => {
  const gate = workflow('Staged-rollout gate')
  const text = flat(gate)
  const crashedUsers = gate.slice(gate.indexOf('5. **Crashed users per version**'), gate.indexOf('6. **Fatal issues only in the new version:**'))

  it('answers exactly PROCEED, HOLD or HALT', () => {
    const verdicts = [...gate.matchAll(/^- \*\*([A-Z]+)\*\* — /gm)].map((m) => m[1])
    assert.deepEqual(verdicts, ['PROCEED', 'HOLD', 'HALT'])
  })

  it('never halts or changes a rollout itself', () => {
    assert.match(text, /\*\*never halts, pauses or changes a rollout itself\*\*/)
    assert.match(text, /Halting is done by the user in Play Console/)
  })

  it('holds instead of estimating when there are no user counts', () => {
    assert.match(text, /With neither, answer \*\*HOLD\*\* and say why\. Never estimate, extrapolate or assume a user count\./)
  })

  it('takes user counts from the crashlytics skill sessions setting, with user-typed counts as the fallback', () => {
    assert.match(text, /Firebase sessions BigQuery export, through the `crashlytics` skill's opt-in sessions table setting/)
    assert.match(text, /Fallback: counts the user types/)
  })

  it('compares versions over an equal-age window and holds when the window is cut short', () => {
    assert.match(text, /same number of days since its own release/)
    assert.match(text, /window is cut short: answer \*\*HOLD\*\*/)
  })

  it('binds every user-supplied value as a query parameter', () => {
    const sql = [...gate.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1])
    assert.equal(sql.length, 5)
    for (const query of sql) {
      assert.doesNotMatch(query, /'\d|"\d/, 'a version or date is written into the SQL')
      assert.match(query, /@new_version/)
    }
  })

  it('counts crashed users in the sessions identity space over the same equal-age windows', () => {
    const query = flat(crashedUsers.match(/```sql\n([\s\S]*?)```/)[1])
    assert.match(query, /COUNT\(DISTINCT s\.instance_id\) AS crashed_users/)
    assert.match(query, /LEFT JOIN sessions AS s ON s\.session_id = c\.firebase_session_id/)
    assert.match(query, /COUNT\(DISTINCT c\.event_id\) AS fatal_events/)
    assert.match(query, /COUNT\(DISTINCT IF\(s\.instance_id IS NULL, c\.event_id, NULL\)\) AS unmatched_fatal_events/)
    assert.doesNotMatch(query, /installation_uuid/)
    const [sessions, crashes] = query.split('LEFT JOIN')
    for (const part of [sessions, crashes]) {
      for (const version of ['new', 'previous']) {
        const window = new RegExp(`display_version = @${version}_version AND (c\\.)?event_timestamp >= @${version}_since AND (c\\.)?event_timestamp < TIMESTAMP_ADD\\(@${version}_since, INTERVAL @days DAY\\)`)
        assert.match(part, window)
      }
    }
    assert.match(flat(crashedUsers), /A version with no row has zero crashed users and zero fatal events\./)
  })

  it('reads an empty crash result as zero and still finds where the crash table starts', () => {
    assert.match(flat(crashedUsers), /In this step and step 6, an empty result is a valid answer and not a failed query/)
    assert.match(flat(crashedUsers), /When step 5 returns no row at all, read the crash table's first event for step 3 with ``SELECT MIN\(event_timestamp\) AS table_starts/)
  })

  it('counts crashed installations only when the user typed the user counts', () => {
    const fallback = crashedUsers.slice(crashedUsers.indexOf('**Only when the user typed the user counts**'))
    assert.match(fallback, /COUNT\(DISTINCT installation_uuid\) AS crashed_installations/)
    assert.match(flat(fallback), /label it in the report as installations not tied to a session/)
    assert.equal(crashedUsers.split('installation_uuid').length - 1, 1)
  })

  it('holds above the unmatched share, except with no fatal event or typed user counts', () => {
    const compare = text.slice(text.indexOf('7. **Compare.**'), text.indexOf('8. **Verdict**'))
    assert.match(compare, /When `unmatched_fatal_events` \/ `fatal_events` is above the maximum unmatched share \(5%\) for either version, answer \*\*HOLD\*\*/)
    assert.match(compare, /Skip this check for a version with no fatal event and for user counts the user typed\./)
    const verdict = text.slice(text.indexOf('8. **Verdict**'))
    const hold = verdict.slice(0, verdict.indexOf('3. **HALT**'))
    assert.match(hold, /the unmatched share is above its maximum/)
  })

  it('uses the same unmatched share as the App Store gate', () => {
    const appstoreGate = fs.readFileSync(path.join(dir, '..', 'appstore', 'references', 'phased-release-gate.md'), 'utf8')
    const theirs = Number(appstoreGate.match(/^max_unmatched_share: ([\d.]+)$/m)[1])
    const ours = ruleSection('Staged-rollout gate thresholds').match(/^\| Maximum unmatched share \| ([\d.]+)% /m)
    assert.ok(ours, 'no maximum unmatched share in the rules file')
    assert.equal(Number(ours[1]) / 100, theirs)
  })

  it('counts fatal crashes with error_type, not the deprecated is_fatal', () => {
    assert.match(gate, /error_type = 'FATAL'/)
    assert.doesNotMatch(gate.replace(/because `is_fatal` is deprecated/, ''), /is_fatal/)
  })

  it('computes the comparison with jq, never by hand', () => {
    assert.match(gate, /^ {3}jq -n --argjson cn CN --argjson un UN --argjson cp CP --argjson up UP /m)
    assert.match(text, /never by hand/)
  })

  it('halts on a Play Console warning before any HOLD, and holds for missing data before the crash comparison', () => {
    const order = ['1. **HALT** when the user reports that Play Console shows the new release above a bad-behaviour threshold, even when an earlier step answered **HOLD**', '2. **HOLD** when user counts are missing', '3. **HALT** when `z`', '4. **HOLD** when a fatal issue', '5. **PROCEED** otherwise'].map((s) => text.indexOf(s))
    assert.ok(order.every((i) => i !== -1), 'a verdict step is missing')
    assert.deepEqual([...order].sort((a, b) => a - b), order)
  })

  it('shows Play vitals thresholds only as Play Console values, never computed from Crashlytics', () => {
    assert.match(text, /user-perceived crash rate 1\.09%, user-perceived ANR rate 0\.47%, 8% per phone model/)
    assert.match(text, /never computed from, or compared with, Crashlytics data/)
    assert.match(text, /never as a crash rate/)
  })
})

describe('playstore crash-data rules', () => {
  it('keeps the counts-not-rates rule, with the gate as its only exception', () => {
    assert.match(skill, /- \*\*Counts, not rates\.\*\* .*never report a "crash rate" or compare a Crashlytics figure against a Play vitals threshold\./)
    assert.match(skill, /The only exception is the \[staged-rollout gate\]\(#staged-rollout-gate\)/)
  })
})

describe('playstore release rules file', () => {
  it('cites a Google source on every rule row', () => {
    const rows = tableRows(rules.split('## Staged-rollout gate thresholds')[0])
    assert.ok(rows.length >= 20, `only ${rows.length} rule rows found`)
    for (const row of rows) assert.match(row, /\]\(https:\/\/(developer\.android\.com|support\.google\.com\/googleplay)\//, `no Google source: ${row}`)
  })

  it('carries the issue thresholds', () => {
    assert.match(rules, /\| User-perceived crash rate \| 1\.09% \| 8% \|/)
    assert.match(rules, /\| User-perceived ANR rate \| 0\.47% \| 8% \|/)
    assert.match(rules, /at least `0x4000`/)
  })

  it('lists every permission group the issue names', () => {
    const permissions = ruleSection('Permissions that need a Play Console declaration')
    for (const name of ['ACCESS_BACKGROUND_LOCATION', 'READ_SMS', 'READ_CALL_LOG', 'MANAGE_EXTERNAL_STORAGE', 'SCHEDULE_EXACT_ALARM', 'FOREGROUND_SERVICE_', 'QUERY_ALL_PACKAGES']) {
      assert.ok(permissions.includes(name), `${name} missing`)
    }
  })
})

describe('playstore tool grants', () => {
  const bash = allowedTools.filter((t) => t.startsWith('Bash(')).map((t) => t.slice(5, -1))

  it('grants no bare find or rm', () => {
    assert.deepEqual(bash.filter((rule) => /^(find|rm)\b/.test(rule)), [])
  })

  it('scopes the SDK and NDK tools with a literal prefix and fixed flags', () => {
    const sdk = bash.filter((rule) => /zipalign|llvm-readelf/.test(rule))
    assert.equal(sdk.length, 3)
    for (const rule of sdk) {
      assert.match(rule, /^"\$ANDROID_(HOME|NDK_HOME)"\//, `${rule} does not start with a literal prefix`)
      assert.match(rule, / (-v -c -P 16 4|-lW) \*$/, `${rule} does not fix its flags`)
    }
  })

  it('scopes mktemp, unzip and objdump to the documented flags', () => {
    for (const rule of ['mktemp -d:*', 'unzip -q -o:*', 'objdump -p *']) assert.ok(bash.includes(rule), `${rule} not granted`)
    assert.deepEqual(bash.filter((rule) => /^(mktemp|unzip|objdump)(:|\*|$)/.test(rule)), [])
  })
})
