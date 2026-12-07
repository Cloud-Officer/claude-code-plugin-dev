'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const scriptPath = path.join(__dirname, '..', 'skills', 'work-issue', 'work-issue.workflow.js')
const body = fs.readFileSync(scriptPath, 'utf8').replace(/^export const meta[\s\S]*?^}\n/m, '')

const refsOf = (label) => label.replace(/^impl:/, '').split('+')

const run = async (args, answer = (refs) => refs.map((ref) => ({ ref, success: true, summary: 'done', branch: 'ignored' }))) => {
  let live = 0
  let peak = 0
  const calls = []
  const agent = async (prompt, opts) => {
    calls.push({ prompt, opts })
    live += 1
    peak = Math.max(peak, live)
    await new Promise((resolve) => setTimeout(resolve, 5))
    live -= 1
    const results = answer(refsOf(opts.label))
    return opts.schema.properties.results ? { results } : results[0]
  }
  const workflow = new Function('args', 'log', 'phase', 'agent', `return (async () => {${body}})()`)
  const result = await workflow(args, () => {}, () => {}, agent)
  return { result, peak, calls }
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
    const { calls, result } = await run({ defaultBranch: 'master', maxParallel: 4, issues: issues(4) })
    assert.deepEqual(calls.map((c) => c.opts.label), ['impl:DEV-1', 'impl:DEV-2', 'impl:DEV-3', 'impl:DEV-4'])
    assert.ok(calls.every((c) => c.opts.isolation === 'worktree' && !c.opts.schema.properties.results))
    assert.ok(result.results.every((r) => r.success))
  })

  it('spreads the issues over one worktree per slot and keeps the caller order', async () => {
    const { calls, result } = await run({ defaultBranch: 'master', maxParallel: 3, issues: issues(7) })
    assert.deepEqual(calls.map((c) => c.opts.label), ['impl:DEV-1+DEV-4+DEV-7', 'impl:DEV-2+DEV-5', 'impl:DEV-3+DEV-6'])
    assert.ok(calls.every((c) => c.opts.isolation === 'worktree'))
    assert.deepEqual(result.results.map((r) => r.ref), issues(7).map((i) => i.ref))
    assert.ok(result.results.every((r) => r.success))
  })

  it('tells a lane agent to keep build folders and give each issue a fresh branch', async () => {
    const { calls } = await run({ defaultBranch: 'master', maxParallel: 1, issues: issues(2) })
    const prompt = calls[0].prompt
    assert.match(prompt, /2 issues of the same repository, one after another, inside ONE isolated git/)
    assert.match(prompt, /git reset --hard && git clean -fd/)
    assert.match(prompt, /Never add `-x` to `git clean`/)
    assert.match(prompt, /### Issue 1 of 2: DEV-1[\s\S]*git checkout -b DEV-1 origin\/master[\s\S]*### Issue 2 of 2: DEV-2[\s\S]*git checkout -b DEV-2 origin\/master/)
  })

  it('keeps solo issues in their own worktree', async () => {
    const list = [...issues(4), { ref: 'DEV-9', tracker: 'jira', solo: true }]
    const { calls } = await run({ defaultBranch: 'master', maxParallel: 3, issues: list })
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
