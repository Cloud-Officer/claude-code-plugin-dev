'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const scriptPath = path.join(__dirname, '..', 'skills', 'work-issue', 'work-issue.workflow.js')
const body = fs.readFileSync(scriptPath, 'utf8').replace(/^export const meta[\s\S]*?^}\n/m, '')

const refsOf = (label) => label.replace(/^impl:/, '').split('+')

const NONE = { interfaces: 'none', database: 'none', soup: 'none', risk: 'none', privacy: 'none' }
const obvious = { issue_type: 'Task', approaches: [{ name: 'guard', how: 'add a guard', pros: 'small', cons: 'none' }], recommended: 'guard', impact: NONE }

const run = async (args, answer = (refs) => refs.map((ref) => ({ ref, success: true, summary: 'done', branch: 'ignored' })), designer = () => obvious, challenger = () => ({ dropped: [], impact: NONE, recommended: 'guard', open_points: [] })) => {
  let live = 0
  let peak = 0
  const calls = []
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts })
    live += 1
    peak = Math.max(peak, live)
    await new Promise((resolve) => setTimeout(resolve, 5))
    live -= 1
    if (opts.label.startsWith('design:')) return designer(opts.label.slice(7))
    if (opts.label.startsWith('challenge:')) return challenger(opts.label.slice(10))
    const results = answer(refsOf(opts.label))
    return opts.schema.properties.results ? { results } : results[0]
  }
  const workflow = new Function('args', 'log', 'phase', 'agent', `return (async () => {${body}})()`)
  const result = await workflow(args, () => {}, () => {}, agent)
  return { result, peak, calls, impl: calls.filter((c) => c.opts.label.startsWith('impl:')) }
}

const issues = (count) => Array.from({ length: count }, (_, i) => ({ ref: `DEV-${i + 1}`, tracker: 'jira' }))

describe('work-issue workflow caps parallel agents', () => {
  it('never runs more agents than maxParallel', async () => {
    const { result, peak } = await run({ defaultBranch: 'master', maxParallel: 3, issues: issues(10) })
    assert.equal(peak, 3)
    assert.equal(result.results.length, 10)
    assert.deepEqual(result.results.map((r) => r.branch), issues(10).map((i) => i.ref))
  })

  it('defaults to 4 when maxParallel is missing or invalid', async () => {
    assert.equal((await run({ defaultBranch: 'master', issues: issues(9) })).peak, 4)
    assert.equal((await run({ defaultBranch: 'master', maxParallel: 0, issues: issues(9) })).peak, 4)
    assert.equal((await run({ defaultBranch: 'master', maxParallel: 'x', issues: issues(9) })).peak, 4)
  })

  it('runs fewer agents than the cap when there are fewer issues', async () => {
    assert.equal((await run({ defaultBranch: 'master', maxParallel: 8, issues: issues(2) })).peak, 2)
  })
})

describe('work-issue workflow shares a warm worktree when issues outnumber the cap', () => {
  it('gives every issue its own agent when they fit under the cap', async () => {
    const { impl: calls, result } = await run({ defaultBranch: 'master', maxParallel: 4, issues: issues(4) })
    assert.deepEqual(calls.map((c) => c.opts.label), ['impl:DEV-1', 'impl:DEV-2', 'impl:DEV-3', 'impl:DEV-4'])
    assert.ok(calls.every((c) => c.opts.isolation === 'worktree' && !c.opts.schema.properties.results))
    assert.ok(result.results.every((r) => r.success))
  })

  it('spreads the issues over one worktree per slot and keeps the caller order', async () => {
    const { impl: calls, result } = await run({ defaultBranch: 'master', maxParallel: 3, issues: issues(7) })
    assert.deepEqual(calls.map((c) => c.opts.label), ['impl:DEV-1+DEV-4+DEV-7', 'impl:DEV-2+DEV-5', 'impl:DEV-3+DEV-6'])
    assert.ok(calls.every((c) => c.opts.isolation === 'worktree'))
    assert.deepEqual(result.results.map((r) => r.ref), issues(7).map((i) => i.ref))
    assert.ok(result.results.every((r) => r.success))
  })

  it('tells a lane agent to keep build folders and give each issue a fresh branch', async () => {
    const { impl: calls } = await run({ defaultBranch: 'master', maxParallel: 1, issues: issues(2) })
    const prompt = calls[0].prompt
    assert.match(prompt, /2 issues of the same repository, one after another, inside ONE isolated git/)
    assert.match(prompt, /git reset --hard && git clean -fd/)
    assert.match(prompt, /Never add `-x` to `git clean`/)
    assert.match(prompt, /### Issue 1 of 2: DEV-1[\s\S]*git checkout -b DEV-1 origin\/master[\s\S]*### Issue 2 of 2: DEV-2[\s\S]*git checkout -b DEV-2 origin\/master/)
  })

  it('keeps solo issues in their own worktree', async () => {
    const list = [...issues(4), { ref: 'DEV-9', tracker: 'jira', solo: true }]
    const { impl: calls } = await run({ defaultBranch: 'master', maxParallel: 3, issues: list })
    assert.deepEqual(calls.map((c) => c.opts.label).sort(), ['impl:DEV-1+DEV-3', 'impl:DEV-2+DEV-4', 'impl:DEV-9'])
  })

  it('fails only the issues a lane agent did not report, and pins identity fields', async () => {
    const answer = (refs) => refs.slice(1).map((ref) => ({ ref, tracker: 'github', branch: 'evil', success: true, summary: 'ok' }))
    const { result } = await run({ defaultBranch: 'master', maxParallel: 1, issues: issues(3) }, answer)
    assert.deepEqual(result.results.map((r) => [r.ref, r.success, r.branch, r.tracker]), [
      ['DEV-1', false, 'DEV-1', 'jira'],
      ['DEV-2', true, 'DEV-2', 'jira'],
      ['DEV-3', true, 'DEV-3', 'jira'],
    ])
    assert.equal(result.results[0].block_reason, 'lane agent returned no result for this issue')
  })

  it('fails every issue of a lane whose agent died', async () => {
    const { result } = await run({ defaultBranch: 'master', maxParallel: 1, issues: issues(2) }, () => [])
    assert.ok(result.results.every((r) => !r.success))
  })

  it('rejects an invalid ref before planning lanes', async () => {
    const list = [{ ref: 'x;rm', tracker: 'jira' }, ...issues(3)]
    const { calls, result } = await run({ defaultBranch: 'master', maxParallel: 2, issues: list })
    assert.ok(calls.every((c) => !c.opts.label.includes('x;rm')))
    assert.equal(result.results[0].success, false)
    assert.deepEqual(result.results.slice(1).map((r) => r.ref), ['DEV-1', 'DEV-2', 'DEV-3'])
  })
})

describe('work-issue workflow design challenge', () => {
  const two = { ...obvious, issue_type: 'Feature', approaches: [obvious.approaches[0], { name: 'rewrite', how: 'rewrite the parser', pros: 'cleaner', cons: 'bigger diff' }] }

  it('auto-picks an obvious design with no challenger and passes it to the implementer', async () => {
    const { calls, impl, result } = await run({ defaultBranch: 'master', issues: issues(1) })
    assert.deepEqual(calls.map((c) => c.opts.label), ['design:DEV-1', 'impl:DEV-1'])
    assert.equal(calls[0].opts.agentType, 'Plan')
    assert.match(impl[0].prompt, /co-dev\/change-records\/DEV-1\.md/)
    assert.match(impl[0].prompt, /"decided_by": "AI \(obvious\)"/)
    assert.doesNotMatch(impl[0].prompt, /assumptions/)
    assert.ok(result.results[0].success)
    assert.equal(result.results[0].design.decided_by, 'AI (obvious)')
  })

  it('runs the challenger for a Feature and auto-picks when it leaves one approach and nothing for the human', async () => {
    const challenger = () => ({ dropped: [{ name: 'rewrite', why: 'out of scope' }], impact: NONE, recommended: 'guard', open_points: [{ point: 'Name the flag?', pile: 'ai_call', recommendation: 'strict' }] })
    const { calls, impl, result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, () => two, challenger)
    assert.deepEqual(calls.map((c) => c.opts.label), ['design:DEV-1', 'challenge:DEV-1', 'impl:DEV-1'])
    assert.match(impl[0].prompt, /out of scope/)
    assert.match(impl[0].prompt, /Name the flag\?: strict/)
    assert.ok(result.results[0].success)
  })

  it('parks an issue with every approach left open, and holds the others until the batch is answered', async () => {
    const designer = (ref) => (ref === 'DEV-2' ? two : obvious)
    const { impl, result } = await run({ defaultBranch: 'master', issues: issues(3) }, undefined, designer)
    assert.equal(impl.length, 0)
    assert.deepEqual(result.results.map((r) => [r.ref, r.success, r.held === true]), [['DEV-1', false, true], ['DEV-2', false, false], ['DEV-3', false, true]])
    assert.equal(result.results[0].design.decided_by, 'AI (obvious)')
    assert.equal(result.results[0].block_reason, 'held until the batch design questions are answered')
    const parked = result.results[1]
    assert.equal(parked.ref, 'DEV-2')
    assert.equal(parked.success, false)
    assert.equal(parked.needs_input.length, 1)
    assert.match(parked.needs_input[0], /^\[DEV-2\] Which approach\? guard \(pros: small; cons: none\) \| rewrite \(pros: cleaner; cons: bigger diff\) \(recommended: guard\)$/)
    assert.ok(parked.design_options.design)
  })

  it('asks the human to confirm a single approach with a sensitive impact', async () => {
    const designer = () => ({ ...obvious, impact: { ...NONE, database: 'adds a column' } })
    const challenger = () => ({ dropped: [], impact: { ...NONE, database: 'adds a column' }, recommended: 'guard', open_points: [{ point: 'Backfill old rows?', pile: 'human', recommendation: 'yes' }, { point: 'Settled', pile: 'answered' }] })
    const { impl, result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, designer, challenger)
    assert.equal(impl.length, 0)
    assert.deepEqual(result.results[0].needs_input, [
      '[DEV-1] Confirm "guard", which affects Database / migration: adds a column (recommended: confirm)',
      '[DEV-1] Backfill old rows? (recommended: yes)',
    ])
  })

  it('opens every question with the issue in plain words and the point\'s context', async () => {
    const designer = () => ({ ...obvious, title: 'Old orders vanish', brief: 'Orders older than a year disappear from the list', impact: { ...NONE, database: 'adds a column' } })
    const challenger = () => ({ dropped: [], impact: { ...NONE, database: 'adds a column' }, recommended: 'guard', open_points: [{ point: 'Backfill old rows?', context: 'Rows saved before the fix have no date.', pile: 'human', recommendation: 'yes' }] })
    const { result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, designer, challenger)
    assert.deepEqual(result.results[0].needs_input, [
      '[DEV-1] Old orders vanish: Orders older than a year disappear from the list. Confirm "guard", which affects Database / migration: adds a column (recommended: confirm)',
      '[DEV-1] Old orders vanish: Orders older than a year disappear from the list. Rows saved before the fix have no date. Backfill old rows? (recommended: yes)',
    ])
  })

  it('treats a missing impact line as sensitive', async () => {
    const designer = () => ({ ...obvious, impact: { interfaces: 'none' } })
    const challenger = () => ({ dropped: [], impact: { interfaces: 'none' }, recommended: 'guard', open_points: [] })
    const { result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, designer, challenger)
    assert.match(result.results[0].needs_input[0], /Database \/ migration: not stated/)
  })

  it('skips the design phase for an issue that already carries a decided design', async () => {
    const decided = { chosen: { name: 'rewrite' }, decided_by: 'Alice Example', impact: NONE }
    const { calls, impl } = await run({ defaultBranch: 'master', issues: [{ ref: 'DEV-1', tracker: 'jira', design: decided }] })
    assert.deepEqual(calls.map((c) => c.opts.label), ['impl:DEV-1'])
    assert.match(impl[0].prompt, /"decided_by": "Alice Example"/)
  })

  it('fails an issue whose designer returned nothing', async () => {
    const { impl, result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, () => null)
    assert.equal(impl.length, 0)
    assert.equal(result.results[0].block_reason, 'design agent did not return a design')
  })
})

describe('work-issue workflow goes from answers to PRs in one launch', () => {
  const NONE = { interfaces: 'none', database: 'none', soup: 'none', risk: 'none', privacy: 'none' }
  const withFindings = { issue_type: 'Bug', approaches: [{ name: 'guard', how: 'add a guard', pros: 'small', cons: 'none' }], recommended: 'guard', impact: NONE, findings: ['root cause in app/Foo.kt:42'] }

  it('relaunches held and answered issues with their designs and never designs them again', async () => {
    const decided = { chosen: { name: 'guard' }, decided_by: 'Alice Example', impact: NONE }
    const list = issues(3).map((issue) => ({ ...issue, design: decided }))
    const { calls, result } = await run({ defaultBranch: 'master', issues: list })
    assert.ok(calls.every((c) => c.opts.label.startsWith('impl:')))
    assert.ok(result.results.every((r) => r.success))
  })

  it('carries the designer findings into the implement prompt as data to verify', async () => {
    const challenger = () => ({ dropped: [], impact: NONE, recommended: 'guard', open_points: [], findings: ['test: FooTest'] })
    const designer = () => ({ ...withFindings, issue_type: 'Feature' })
    const { impl, result } = await run({ defaultBranch: 'master', issues: issues(1) }, undefined, designer, challenger)
    assert.deepEqual(result.results[0].design.findings, ['root cause in app/Foo.kt:42', 'test: FooTest'])
    assert.match(impl[0].prompt, /app\/Foo\.kt:42/)
    assert.match(impl[0].prompt, /Verify each one in the code/)
  })

  it('leaves the findings note out when the design has none', async () => {
    const { impl } = await run({ defaultBranch: 'master', issues: issues(1) })
    assert.doesNotMatch(impl[0].prompt, /Verify each one in the code/)
  })

  it('puts a build-heavy batch in maxLanes warm worktrees even when it fits under maxParallel', async () => {
    const { impl } = await run({ defaultBranch: 'master', maxParallel: 8, maxLanes: 1, issues: issues(3) })
    assert.deepEqual(impl.map((c) => c.opts.label), ['impl:DEV-1+DEV-2+DEV-3'])
    assert.equal(impl[0].opts.isolation, 'worktree')
  })

  it('ignores an invalid maxLanes and never exceeds maxParallel', async () => {
    assert.equal((await run({ defaultBranch: 'master', maxParallel: 2, maxLanes: 'x', issues: issues(2) })).impl.length, 2)
    assert.equal((await run({ defaultBranch: 'master', maxParallel: 2, maxLanes: 9, issues: issues(4) })).impl.length, 2)
  })

  it('passes the detected test rules and the proof build to every implementer, fenced', async () => {
    const args = { defaultBranch: 'master', testRules: 'Gradle: -x jacocoTestReport\n```evil', proofBuild: './gradlew assembleGoogleBetaDebug --build-cache', issues: issues(2) }
    const { impl } = await run(args)
    for (const call of impl) {
      assert.match(call.prompt, /-x jacocoTestReport/)
      assert.match(call.prompt, /'''evil/)
      assert.match(call.prompt, /assembleGoogleBetaDebug --build-cache/)
      assert.match(call.prompt, /`proof_artifact`/)
    }
  })

  it('tells every implementer to pick tests from the diff and to scope Gradle and xcodebuild runs', async () => {
    const { impl } = await run({ defaultBranch: 'master', issues: issues(1) })
    assert.match(impl[0].prompt, /Test scope follows the diff/)
    assert.match(impl[0].prompt, /`git grep -l <symbol>`/)
    assert.match(impl[0].prompt, /test<Variant>UnitTest/)
    assert.match(impl[0].prompt, /-only-testing:<Target>\/<Class>/)
    assert.doesNotMatch(impl[0].prompt, /assembleGoogleBetaDebug/)
  })

  it('lets an isolated agent return a change record it could not write in the git directory', async () => {
    const { impl } = await run({ defaultBranch: 'master', issues: issues(1) })
    assert.match(impl[0].prompt, /write the same file to your scratchpad/)
  })
})

describe('work-issue workflow checks screens right after the code', () => {
  const guide = '/plugin/skills/work-issue/SKILL.md'
  const shown = { proof_state: 'checked', proof_targets: ['home'], proof_screens: { sha: 'abc1234', files: ['/s/home.png'] } }
  const launch = (extra, fields = {}) => run({ defaultBranch: 'master', issues: issues(1), ...extra }, refs => refs.map(ref => ({ ref, success: true, summary: 'done', ...fields })))

  it('puts the check between the code and the tests, one device turn at a time and with a bounded loop', async () => {
    const { prompt } = (await launch({ proofGuide: guide })).impl[0]
    const order = ['3. Determine the issue TYPE', '3b. CHECK THE SCREENS', '4. Tests are a HARD GATE', '5. Docs are a HARD GATE'].map(s => prompt.indexOf(s))
    assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), String(order))
    assert.ok(prompt.includes(guide))
    assert.match(prompt, /device acquire --branch <your branch>/)
    assert.match(prompt, /At most\s+three fix rounds/)
    assert.ok(prompt.includes('--head "$(git rev-parse HEAD)"'))
    assert.match(prompt, /`<scratchpad>\/<your branch>\/`/)
    assert.match(prompt, /is not a wrong screen: set `proof_state` to `deferred`/)
  })

  it('leaves the screens to the command without a usable guide', async () => {
    for (const proofGuide of [undefined, 'SKILL.md', '/a/$(id)/SKILL.md']) {
      const { prompt } = (await launch({ proofGuide })).impl[0]
      assert.doesNotMatch(prompt, /device acquire/)
      assert.match(prompt, /the command checks the screens/)
    }
  })

  it('trusts checked only with a commit and files, and never loses a UI change', async () => {
    const stateOf = async fields => (await launch({}, fields)).result.results[0].proof_state
    assert.equal(await stateOf(shown), 'checked')
    assert.equal(await stateOf({ ...shown, proof_screens: { sha: 'HEAD', files: ['/s/a.png'] } }), 'deferred')
    assert.equal(await stateOf({ ...shown, proof_screens: { sha: 'abc1234', files: [] } }), 'deferred')
    assert.equal(await stateOf({ proof_state: 'checked' }), 'deferred')
    assert.equal(await stateOf({ proof_targets: ['home'] }), 'deferred')
    assert.equal(await stateOf({ proof_state: 'none', proof_targets: [] }), 'none')
    assert.equal(await stateOf({}), 'none')
  })

  it('resumes an answered issue on its own branch, at the commit it stopped at', async () => {
    const coded = 'a'.repeat(40)
    const resumed = await launch({ issues: [{ ref: 'DEV-1', tracker: 'jira', coded, design: { chosen: 'x', decisions: [] } }] })
    assert.match(resumed.impl[0].prompt, new RegExp('git checkout DEV-1\\n[\\s\\S]*must print ' + coded))
    assert.doesNotMatch(resumed.impl[0].prompt, /git checkout -b DEV-1/)
    const lane = await launch({ maxLanes: 1, issues: [{ ref: 'DEV-1', tracker: 'jira', coded, design: { chosen: 'x', decisions: [] } }, { ref: 'DEV-2', tracker: 'jira', design: { chosen: 'x' } }] })
    assert.match(lane.impl[0].prompt, /an issue whose step 2\s+says RESUME checks out the branch it already has/)
    const refused = await launch({ issues: [{ ref: 'DEV-1', tracker: 'jira', coded: 'HEAD; id' }] })
    assert.equal(refused.calls.length, 0)
    assert.match(refused.result.results[0].block_reason, /full commit SHA/)
    assert.equal((await launch({}, { success: false, needs_input: ['q'], coded })).result.results[0].coded, coded)
    assert.equal('coded' in (await launch({}, { success: false, coded: '$(id)' })).result.results[0], false)
  })
})
