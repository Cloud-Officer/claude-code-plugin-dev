'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')

const workflow = fs.readFileSync(path.join(__dirname, '..', 'skills', 'code-review-deep', 'code-review-deep.workflow.js'), 'utf8')

function infraPrompt () {
  const start = workflow.indexOf('const A_INFRA')
  assert.ok(start >= 0, 'code-review-deep.workflow.js has no A_INFRA reviewer')
  const end = workflow.indexOf('\nconst ', start + 1)
  return workflow.slice(start, end < 0 ? undefined : end).replace(/'\s*,\s*'/g, ' ').replace(/\s+/g, ' ')
}

describe('code-review-deep IaC cost review never recommends commitment purchases', () => {
  it('no longer asks for reserved capacity opportunities', () => {
    assert.doesNotMatch(workflow, /reserved capacity opportunities/i)
  })

  it('names Reserved Instances, Savings Plans and other commitments in a never-recommend clause', () => {
    const prompt = infraPrompt()
    const clause = /Never recommend ([^.]*)\./.exec(prompt)
    assert.ok(clause, 'A_INFRA has no never-recommend clause')
    for (const term of ['Reserved Instances', 'Savings Plans', 'Capacity Reservations', 'committed-use discounts', 'Azure reservations', 'any term or payment option']) {
      assert.ok(clause[1].includes(term), 'never-recommend clause lacks ' + term)
    }
  })

  it('keeps the flexible cost levers and the estimate of monthly savings', () => {
    const prompt = infraPrompt()
    for (const lever of ['right-sizing', 'Graviton', 'storage tiers', 'idle or orphaned resources', 'scheduling non-production', 'estimate monthly savings']) {
      assert.ok(prompt.includes(lever), 'A_INFRA cost item lacks ' + lever)
    }
  })

  it('allows only flagging an existing commitment the IaC leaves unused, never a renewal', () => {
    const prompt = infraPrompt()
    assert.match(prompt, /existing commitment[^.]*unused/)
    assert.match(prompt, /never recommend (its )?renewal/i)
  })
})
