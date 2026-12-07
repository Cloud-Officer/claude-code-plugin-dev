export const WATCHED = ['work-issue-parallel', 'sprint-quick-wins-analyse', 'code-review-deep']
const MAX_RUNS = 5
const STEP_LENGTH = 60
const OUTCOME_LENGTH = 80
const MIN = 60 * 1000
const BRANCH = /\bgit\s+(?:-C\s+\S+\s+)?(?:checkout\s+-b|switch\s+-c)\s+(?:issue-(\d+)|([A-Z][A-Z0-9]{1,9}-\d+))\b/
const PHASES = [
  [/\bgit\s+commit\b/, 'committing'],
  [/\bgit\s+(?:-C\s+\S+\s+)?(?:checkout\s+-b|switch\s+-c|fetch|worktree)\b/, 'branching'],
  [/\b(?:gh\s+issue\s+view|jira\s+issue\s+view)\b/, 'reading the issue'],
  [/\b(?:node\s+--test|npm\s+(?:run\s+)?test|npx\s+(?:jest|vitest)|jest|vitest|pytest|rspec|go\s+test|cargo\s+test|swift\s+test|phpunit|xcodebuild\b[^|;&]*\btest|gradlew?\b[^|;&]*\btest|mvn\b[^|;&]*\btest)/, 'testing'],
  [/\b(?:linters|eslint|rubocop|ruff|golangci-lint|clippy|swiftlint|markdownlint(?:-cli2)?|yamllint|shellcheck|ktlint|detekt|semgrep)\b|\bgradlew?\b[^|;&]*\blint/, 'linting'],
  [/\b(?:gradlew?|xcodebuild|swift\s+build|cargo\s+build|mvn|make)\b/, 'building'],
]

export function workflowName(input) {
  if (typeof input?.name === 'string' && input.name) return input.name

  const meta = /export\s+const\s+meta\s*=\s*\{[\s\S]*?\bname:\s*(['"])([\w.-]+)\1/.exec(String(input?.script ?? ''))

  return meta ? meta[2] : null
}

export function isWatched(name) {
  return WATCHED.includes(name)
}

export function refsOf(label) {
  const match = /^[\w-]+:(.+)$/.exec(String(label ?? ''))
  const refs = match ? match[1].split('+').map(part => refOf('x:' + part)) : []

  return refs.length > 0 && refs.every(Boolean) ? refs : []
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
      : { ...run, agents: [...run.agents, { id: agentId, label, ref: refsOf(label)[0] ?? null, refs: refsOf(label), step: 'starting', phase: 'starting', status: 'running', pr: null, startedAt: at, endedAt: null, edits: 0, tests: 0, outcome: null }] }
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

export function phaseOf(tool, input) {
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) return 'editing'
  if (['Read', 'Grep', 'Glob'].includes(tool)) return 'exploring'
  if (tool === 'StructuredOutput') return 'reporting'
  if (/(?:issue_read|getJiraIssue)$/.test(tool)) return 'reading the issue'
  if (tool !== 'Bash') return null

  const command = String(input?.command ?? '')

  return PHASES.find(([pattern]) => pattern.test(command))?.[1] ?? 'running commands'
}

export function noteCall(runs, agentId, { tool, input }) {
  const phase = phaseOf(tool, input)
  const branch = tool === 'Bash' ? BRANCH.exec(String(input?.command ?? '')) : null

  return updateAgent(runs, agentId, agent => (agent.status !== 'running' ? agent : {
    ...agent,
    step: describeCall(tool, input),
    phase: phase ?? agent.phase ?? 'working',
    edits: (agent.edits ?? 0) + (phase === 'editing' ? 1 : 0),
    tests: (agent.tests ?? 0) + (phase === 'testing' ? 1 : 0),
    ref: branch ? branch[1] ?? branch[2] : agent.ref,
  }))
}

function clip(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()

  return line.length > OUTCOME_LENGTH ? line.slice(0, OUTCOME_LENGTH - 1) + '…' : line
}

function parseReport(text) {
  const raw = String(text ?? '').trim()
  const start = raw.indexOf('{')

  if (start < 0) return null

  try {
    return JSON.parse(raw.slice(start, raw.lastIndexOf('}') + 1))
  } catch {
    return null
  }
}

export function outcomeOf(text) {
  const report = parseReport(text)

  if (report === null || typeof report !== 'object') return null

  if (Array.isArray(report.results)) {
    const ready = report.results.filter(one => one?.success === true).length
    const blocked = report.results.length - ready

    return { ok: ready > 0, text: ready + ' ready' + (blocked ? ', ' + blocked + ' blocked' : '') }
  }

  if (typeof report.success !== 'boolean') return null

  return report.success
    ? { ok: true, text: clip(report.pr_title || report.title || report.summary || 'ready') }
    : { ok: false, text: clip('blocked: ' + (report.block_reason || 'no reason given')) }
}

export function finishAgent(runs, agentId, status, { at = null, text } = {}) {
  const outcome = outcomeOf(text)
  const ended = { completed: 'done', failed: 'failed', stopped: 'stopped' }[status] ?? 'done'
  const end = ended === 'done' && outcome?.ok === false ? 'failed' : ended

  return updateAgent(runs, agentId, agent => ({ ...agent, status: end, step: end, phase: end, endedAt: agent.endedAt ?? at, outcome: outcome?.text ?? agent.outcome ?? null }))
}

export function agentName(agent) {
  const refs = agent.refs ?? []

  if (refs.length > 1) {
    const at = refs.indexOf(agent.ref)

    return agent.status === 'running' && at >= 0 ? agent.ref + ' (' + (at + 1) + ' of ' + refs.length + ')' : refs.join(' + ')
  }

  return agent.ref ?? agent.label
}

export function agentSummary(agent, now) {
  const parts = []

  if (typeof agent.startedAt === 'number') parts.push(Math.max(0, Math.round(((agent.endedAt ?? now) - agent.startedAt) / MIN)) + ' min')
  if (agent.status === 'running') {
    const counts = [agent.edits ? agent.edits + (agent.edits === 1 ? ' edit' : ' edits') : '', agent.tests ? agent.tests + (agent.tests === 1 ? ' test run' : ' test runs') : ''].filter(Boolean)
    parts.push((agent.phase ?? 'working') + (counts.length ? ' (' + counts.join(', ') + ')' : ''))
  }

  return parts.join(' · ')
}

function mentions(haystack, ref) {
  const found = /^\d+$/.test(ref) ? haystack.matchAll(/(?:#|issue-|issues\/)(\d+)/g) : haystack.matchAll(/(?<![A-Z0-9])([A-Z][A-Z0-9]{1,9}-\d+)/g)

  return [...found].some(match => match[1] === ref)
}

function agentRefs(agent) {
  return agent.refs?.length ? agent.refs : [agent.ref].filter(Boolean)
}

function withPr(agent, url) {
  const prs = agent.prs ?? (agent.pr ? [agent.pr] : [])

  return { ...agent, pr: url, prs: prs.includes(url) ? prs : [...prs, url] }
}

export function attachPr(runs, { agentId, haystack, url }) {
  if (agentId && hasAgent(runs, agentId)) return updateAgent(runs, agentId, agent => withPr(agent, url))

  const matches = agent => agentRefs(agent).some(ref => mentions(haystack, ref))
  const run = [...runs].reverse().find(one => one.agents.some(matches))

  if (!run) return runs

  return updateAgent(runs, run.agents.find(matches).id, agent => withPr(agent, url))
}

export function visible(runs) {
  return runs.filter(run => isWatched(run.name)).reverse()
}

export function tally(run) {
  const done = run.agents.filter(agent => agent.status !== 'running').length

  return done + '/' + run.agents.length + ' done'
}

export function runsText(runs, now = Date.now()) {
  const shown = visible(runs)

  if (shown.length === 0) return 'No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.'

  return shown.map(run => [
    run.name + ' (' + tally(run) + ')',
    ...run.agents.map(agent => '  ' + [agentName(agent), agentSummary(agent, now), agent.status === 'running' ? (agent.step === agent.phase ? null : agent.step) : agent.outcome ?? agent.step, ...(agent.prs ?? [agent.pr])].filter(Boolean).join(' — ')),
  ].join('\n')).join('\n\n')
}
