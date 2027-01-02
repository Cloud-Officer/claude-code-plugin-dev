'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { ROOT, loadHelpers, workflowScript } = require('../scripts/workflow-helpers.js')

const AGENTS = ['A_SECURITY', 'A_QUALITY', 'A_BUGS', 'A_TESTING', 'A_DEPS', 'A_REPO_CI', 'A_DOCS', 'A_CONSISTENCY', 'A_BACKEND', 'A_INFRA', 'A_LOCALE_ML', 'A_PROMPTS', 'A_API_COMPAT']
const logged = []
const helpers = loadHelpers(
  workflowScript('code-review-deep'),
  [...AGENTS, 'DEPS_HANDOFF', 'CORE_AGENTS', 'selectAgents', 'collectApiChanges', 'cleanBaseRef'],
  { log: (m) => logged.push(m) },
)
const { A_API_COMPAT, A_DEPS, DEPS_HANDOFF, selectAgents, collectApiChanges, cleanBaseRef } = helpers

const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'openapi')
const keys = (agents) => agents.map((a) => a.key)
const depsPrompt = (agents) => agents.find((a) => a.key === 'deps').prompt

describe('code-review-deep api-compat agent selection', () => {
  const cases = [
    { name: 'specs and a base ref', stack: { hasOpenAPISpecs: true }, ref: 'abc123', runs: true },
    { name: 'specs without a base ref', stack: { hasOpenAPISpecs: true }, ref: '', runs: false },
    { name: 'a base ref without specs', stack: { hasOpenAPISpecs: false }, ref: 'v1.2.0', runs: false },
    { name: 'flag missing from the scout', stack: {}, ref: 'main', runs: false },
    { name: 'neither', stack: {}, ref: '', runs: false },
  ]

  for (const c of cases) {
    it(`${c.runs ? 'runs' : 'skips'} api-compat with ${c.name}`, () => {
      const selected = selectAgents(c.stack, c.ref)
      assert.equal(keys(selected).includes('api-compat'), c.runs)
      assert.equal(depsPrompt(selected).includes(DEPS_HANDOFF), c.runs)
    })
  }

  it('keeps every core agent and the other conditional agents alongside api-compat', () => {
    const selected = keys(selectAgents({ hasOpenAPISpecs: true, hasBackend: true, hasUI: true }, 'main'))
    assert.deepEqual(selected, ['security', 'quality', 'bugs', 'testing', 'deps', 'repo-ci', 'docs', 'consistency', 'backend', 'i18n-ml', 'api-compat'])
  })

  it('never mutates the shared deps agent when adding the hand-off', () => {
    const before = A_DEPS.prompt
    selectAgents({ hasOpenAPISpecs: true }, 'main')
    selectAgents({ hasOpenAPISpecs: true }, 'main')
    assert.equal(A_DEPS.prompt, before)
    assert.equal(depsPrompt(selectAgents({ hasOpenAPISpecs: true }, 'main')).split(DEPS_HANDOFF).length, 2)
  })
})

describe('code-review-deep base ref guard', () => {
  for (const ref of ['main', 'origin/master', 'v1.2.0', 'release/2026-12', '0123abcd', 'feature_x.y']) {
    it(`accepts ${ref}`, () => assert.equal(cleanBaseRef(ref), ref))
  }

  it('trims surrounding whitespace', () => assert.equal(cleanBaseRef('  main \n'), 'main'))

  for (const ref of [undefined, null, '', '   ']) {
    it(`treats ${JSON.stringify(ref)} as no base ref`, () => assert.equal(cleanBaseRef(ref), ''))
  }

  const hostile = ['main; rm -rf /', '$(touch pwned)', '`id`', '--output=/tmp/x', '-p', 'a b', 'main..HEAD', 'main...HEAD', 'ref</repo_context>', "it's", 'a|b', 'a&b', 'café']
  for (const ref of hostile) {
    it(`rejects ${JSON.stringify(ref)} and logs it`, () => {
      logged.length = 0
      assert.equal(cleanBaseRef(ref), '')
      assert.equal(logged.length, 1)
    })
  }
})

describe('code-review-deep api-compat prompt', () => {
  const prompt = A_API_COMPAT.prompt

  it('uses the COMPAT prefix with SEC for auth changes', () => {
    assert.equal(A_API_COMPAT.idPrefix, 'COMPAT')
    assert.match(A_API_COMPAT.subPrefixes, /SEC \(changed auth requirement\)/)
  })

  const categories = [
    /removed path or removed HTTP method/,
    /removed response field/,
    /new required request field or new required parameter/,
    /narrowed type or enum/,
    /changed field type/,
    /removed status code/,
    /changed auth requirement[^\n]*\(SEC, High\)/,
  ]
  for (const re of categories) {
    it(`names the breaking category ${re.source}`, () => assert.match(prompt, re))
  }

  it('covers YAML, JSON and split-file $ref resolution at both refs', () => {
    assert.match(prompt, /YAML or JSON/)
    assert.match(prompt, /resolve every \$ref/)
    assert.match(prompt, /refs to other files/)
    assert.match(prompt, /at both refs/)
  })

  it('prefers oasdiff when installed and documents the manual fallback', () => {
    assert.match(prompt, /command -v oasdiff/)
    assert.match(prompt, /oasdiff changelog --format json/)
    assert.match(prompt, /Fallback when oasdiff is not installed/)
    assert.match(prompt, /not by oasdiff's level/)
  })

  it('passes a spec path to oasdiff only in single quotes', () => {
    assert.ok(prompt.includes(`oasdiff changelog --format json "$BASE_DIR"/'<path>' './<path>'`))
    assert.doesNotMatch(prompt, /\$BASE_DIR\/<path>| <path> for each/)
  })

  it('keeps a path with any other character out of the shell and compares it by hand', () => {
    const step = prompt.replace(/\s+/g, ' ').split('3. Tool first')[1].split('4. Fallback')[0]
    assert.match(step, /outside \[A-Za-z0-9\._\/-\] is never passed to a shell command/)
    assert.match(step, /compare that spec by hand as in step 4, opening both copies with the Read tool/)
  })

  it('diffs against the base ref and unpacks it only into a fresh temp dir', () => {
    assert.match(prompt, /git diff --name-only <base_ref>\.\.\.HEAD/)
    assert.match(prompt, /mktemp -d/)
    assert.match(prompt, /git archive <base_ref>/)
  })

  it('returns non-breaking changes in api_changes, not as issues', () => {
    assert.match(prompt, /are NOT\s+issues: return each in api_changes/)
    assert.match(prompt, /kind: "non-breaking"/)
  })
})

describe('code-review-deep api_changes collection', () => {
  const change = { file: 'openapi.yaml', change: 'GET /owners added', kind: 'non-breaking' }
  const item = (key, review) => ({ agentDef: { key }, review })

  it('returns the api-compat agent changes', () => {
    const reviewed = [item('deps', { api_changes: [{ file: 'x', change: 'y', kind: 'breaking' }] }), item('api-compat', { api_changes: [change] })]
    assert.deepEqual(collectApiChanges(reviewed), [change])
  })

  it('is empty when api-compat did not run, failed, or returned no list', () => {
    assert.deepEqual(collectApiChanges([item('deps', { issues: [] })]), [])
    assert.deepEqual(collectApiChanges([item('api-compat', null)]), [])
    assert.deepEqual(collectApiChanges([null, item('api-compat', { issues: [] })]), [])
    assert.deepEqual(collectApiChanges([item('api-compat', { api_changes: 'none' })]), [])
    assert.deepEqual(collectApiChanges(undefined), [])
  })

  it('drops entries that are not objects', () => {
    assert.deepEqual(collectApiChanges([item('api-compat', { api_changes: [null, 'text', change] })]), [change])
  })
})

const PAIRS = {
  'removed-path': /^api-path-removed/,
  'removed-response-field': /^response-.*property-removed$/,
  'new-required-parameter': /^new-required-request-parameter$/,
  'narrowed-enum': /enum-value-removed$/,
  'changed-field-type': /type-changed$/,
  'removed-status-code': /status-removed$/,
  'changed-auth': /^api-security-/,
  'ref-split-files': /^response-.*property-removed$/,
  'non-breaking': null,
}

function specFile (dir) {
  return fs.readdirSync(dir).find((f) => /^openapi\.(ya?ml|json)$/.test(f))
}

function refTargets (text) {
  return [...text.matchAll(/\$ref["']?\s*:\s*["']?([^"'\s#][^"'\s#]*)/g)].map((m) => m[1])
}

function checkTree (dir, file, seen = new Set()) {
  const full = path.join(dir, file)
  if (seen.has(full)) return
  seen.add(full)
  assert.ok(fs.existsSync(full), `missing $ref target ${full}`)
  const text = fs.readFileSync(full, 'utf8')
  if (file.endsWith('.json')) JSON.parse(text)
  for (const ref of refTargets(text)) checkTree(path.dirname(full), ref, seen)
}

describe('code-review-deep OpenAPI fixture pairs', () => {
  const oasdiff = spawnSync('sh', ['-c', 'command -v oasdiff'], { encoding: 'utf8' }).status === 0

  it('has exactly one pair per case', () => {
    assert.deepEqual(fs.readdirSync(FIXTURES).sort(), Object.keys(PAIRS).sort())
  })

  for (const [name, expected] of Object.entries(PAIRS)) {
    it(`${name}: both sides exist, parse and resolve their $ref files`, () => {
      for (const side of ['base', 'head']) {
        const dir = path.join(FIXTURES, name, side)
        const file = specFile(dir)
        assert.ok(file, `${name}/${side} has no openapi spec`)
        assert.match(fs.readFileSync(path.join(dir, file), 'utf8'), /^\{?\s*"?openapi"?\s*:\s*"?3\./m)
        checkTree(dir, file)
      }
    })

    it(`${name}: oasdiff reports ${expected ? 'the expected change' : 'no breaking change'}`, { skip: !oasdiff && 'oasdiff not installed' }, () => {
      const base = path.join(FIXTURES, name, 'base', specFile(path.join(FIXTURES, name, 'base')))
      const head = path.join(FIXTURES, name, 'head', specFile(path.join(FIXTURES, name, 'head')))
      if (expected) {
        const ids = JSON.parse(execFileSync('oasdiff', ['changelog', '--format', 'json', base, head], { encoding: 'utf8' })).map((c) => c.id)
        assert.ok(ids.some((id) => expected.test(id)), `${name}: ${ids.join(', ')}`)
      } else {
        assert.equal(spawnSync('oasdiff', ['breaking', '--fail-on', 'WARN', base, head]).status, 0)
      }
    })
  }
})
