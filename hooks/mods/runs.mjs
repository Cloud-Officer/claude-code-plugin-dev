export const WATCHED = ['work-issue-parallel', 'sprint-quick-wins-analyse', 'code-review-deep']
const MAX_RUNS = 5
const STEP_LENGTH = 60

export function workflowName(input) {
  if (typeof input?.name === 'string' && input.name) return input.name

  const meta = /export\s+const\s+meta\s*=\s*\{[\s\S]*?\bname:\s*(['"])([\w.-]+)\1/.exec(String(input?.script ?? ''))

  return meta ? meta[2] : null
}

export function isWatched(name) {
  return WATCHED.includes(name)
}

export function refOf(label) {
  const match = /^[\w-]+:(?:#?(\d+)|([A-Z][A-Z0-9]{1,9}-\d+))$/.exec(String(label ?? ''))

  return match ? match[1] ?? match[2] : null
}

function shorten(text) {
  const line = String(text ?? '').trim().split('\n')[0]

  return line.length > STEP_LENGTH ? line.slice(0, STEP_LENGTH - 1) + '…' : line
}

function base(path) {
  return String(path ?? '').split('/').pop()
}

export function describeCall(tool, input) {
  const name = String(tool)
  const detail = {
    Bash: () => input?.command,
    Read: () => base(input?.file_path),
    Edit: () => base(input?.file_path),
    Write: () => base(input?.file_path),
    NotebookEdit: () => base(input?.notebook_path),
    Grep: () => input?.pattern,
    Glob: () => input?.pattern,
    Skill: () => input?.skill,
    Agent: () => input?.description,
  }[name]?.()
  const label = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') : name

  return detail ? label + ': ' + shorten(detail) : label
}

function update(runs, runId, change) {
  return runs.map(run => (run.runId === runId ? change(run) : run))
}

function ensureRun(runs, runId, at) {
  if (runs.some(run => run.runId === runId)) return runs

  return [...runs, { runId, name: null, startedAt: at, agents: [] }].slice(-MAX_RUNS)
}

export function startRun(runs, { runId, name, at }) {
  return update(ensureRun(runs, runId, at), runId, run => ({ ...run, name: name ?? run.name }))
}

export function addAgent(runs, { runId, agentId, label, at }) {
  return update(ensureRun(runs, runId, at), runId, run => (
    run.agents.some(agent => agent.id === agentId)
      ? run
      : { ...run, agents: [...run.agents, { id: agentId, label, ref: refOf(label), step: 'starting', status: 'running', pr: null }] }
  ))
}

function updateAgent(runs, agentId, change) {
  return runs.map(run => (
    run.agents.some(agent => agent.id === agentId)
      ? { ...run, agents: run.agents.map(agent => (agent.id === agentId ? change(agent) : agent)) }
      : run
  ))
}

export function hasAgent(runs, agentId) {
  return runs.some(run => run.agents.some(agent => agent.id === agentId))
}

export function setStep(runs, agentId, step) {
  return updateAgent(runs, agentId, agent => (agent.status === 'running' ? { ...agent, step } : agent))
}

export function finishAgent(runs, agentId, status) {
  const end = { completed: 'done', failed: 'failed', stopped: 'stopped' }[status] ?? 'done'

  return updateAgent(runs, agentId, agent => ({ ...agent, status: end, step: end }))
}

function mentions(haystack, ref) {
  const found = /^\d+$/.test(ref) ? haystack.matchAll(/(?:#|issue-|issues\/)(\d+)/g) : haystack.matchAll(/(?<![A-Z0-9])([A-Z][A-Z0-9]{1,9}-\d+)/g)

  return [...found].some(match => match[1] === ref)
}

export function attachPr(runs, { agentId, haystack, url }) {
  if (agentId && hasAgent(runs, agentId)) return updateAgent(runs, agentId, agent => ({ ...agent, pr: url }))

  const run = [...runs].reverse().find(one => one.agents.some(agent => agent.ref && mentions(haystack, agent.ref)))

  if (!run) return runs

  const target = run.agents.find(agent => agent.ref && mentions(haystack, agent.ref))

  return updateAgent(runs, target.id, agent => ({ ...agent, pr: url }))
}

export function visible(runs) {
  return runs.filter(run => isWatched(run.name)).reverse()
}

export function tally(run) {
  const done = run.agents.filter(agent => agent.status !== 'running').length

  return done + '/' + run.agents.length + ' done'
}

export function runsText(runs) {
  const shown = visible(runs)

  if (shown.length === 0) return 'No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.'

  return shown.map(run => [
    run.name + ' (' + tally(run) + ')',
    ...run.agents.map(agent => '  ' + (agent.ref ?? agent.label) + ' — ' + agent.step + (agent.pr ? ' — ' + agent.pr : '')),
  ].join('\n')).join('\n\n')
}
