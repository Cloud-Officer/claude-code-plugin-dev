export const WATCHED = ['work-issue-parallel', 'sprint-quick-wins-analyse', 'code-review-deep']
const MAX_RUNS = 5
const STEP_LENGTH = 60
const OUTCOME_LENGTH = 80
const BRANCH = /\bgit\s+(?:-C\s+\S+\s+)?(?:checkout(?:\s+-b)?|switch(?:\s+-c)?)\s+(?:issue-(\d+)|([A-Z][A-Z0-9]{1,9}-\d+))\b/
const PHASES = [
  [/\bproof\.js\b|\bsimctl\b|\badb\b/, 'checking screens'],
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

function ensureRun(runs, runId) {
  if (runs.some(run => run.runId === runId)) return runs

  return [...runs, { runId, name: null, agents: [] }].slice(-MAX_RUNS)
}

export function startRun(runs, { runId, name, toolUseId }) {
  return update(ensureRun(runs, runId), runId, run => ({ ...run, name: name ?? run.name, ...(toolUseId ? { toolUseId } : {}) }))
}

export function addAgent(runs, { runId, agentId, label }) {
  return update(ensureRun(runs, runId), runId, run => (
    run.agents.some(agent => agent.id === agentId)
      ? run
      : { ...run, agents: [...run.agents, { id: agentId, label, ref: refsOf(label)[0] ?? null, refs: refsOf(label), step: 'starting', phase: 'starting', status: 'running', pr: null, edits: 0, tests: 0, outcome: null }] }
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
  if (!report.success && Array.isArray(report.needs_input) && report.needs_input.length > 0) return { ok: false, question: true, text: clip('question: ' + report.needs_input[0]) }

  return report.success
    ? { ok: true, text: clip(report.pr_title || report.title || report.summary || 'ready') }
    : { ok: false, text: clip('blocked: ' + (report.block_reason || 'no reason given')) }
}

export function issueResult(one) {
  return {
    ok: one?.success === true,
    question: Array.isArray(one?.needs_input) && one.needs_input.length > 0,
    tests: typeof one?.test_status === 'string' && one.test_status.trim() !== '',
    docs: typeof one?.docs_status === 'string' && one.docs_status.trim() !== '',
    proof: one?.proof_state === 'checked' ? 'checked' : Array.isArray(one?.proof_targets) && one.proof_targets.length > 0 ? 'due' : 'none',
    reason: one?.success === true ? null : String(one?.block_reason ?? '') || null,
  }
}

export function reportResults(text) {
  const report = parseReport(text)

  if (report === null || typeof report !== 'object') return {}

  const list = Array.isArray(report.results) ? report.results : typeof report.success === 'boolean' ? [report] : []

  return Object.fromEntries(list.filter(one => one?.ref !== undefined && one?.ref !== null).map(one => [String(one.ref), issueResult(one)]))
}

export function finishAgent(runs, agentId, status, { text } = {}) {
  const outcome = outcomeOf(text)
  const ended = { completed: 'done', failed: 'failed', stopped: 'stopped' }[status] ?? 'done'
  const end = ended === 'done' && outcome?.ok === false ? 'failed' : ended

  const results = reportResults(text)

  return updateAgent(runs, agentId, agent => ({ ...agent, status: end, step: end, phase: end, outcome: outcome?.text ?? agent.outcome ?? null, ...(Object.keys(results).length ? { results } : {}) }))
}

export function agentName(agent) {
  const refs = agent.refs ?? []

  if (refs.length > 1) {
    const at = refs.indexOf(agent.ref)

    return agent.status === 'running' && at >= 0 ? agent.ref + ' (' + (at + 1) + ' of ' + refs.length + ')' : refs.join(' + ')
  }

  return agent.ref ?? agent.label
}

export function agentSummary(agent) {
  const parts = []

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

function isShippedWith(haystack, ref) {
  const id = ref.replace(/[^A-Za-z0-9-]/g, '')
  const own = /^\d+$/.test(id) ? '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+#' + id + '\\b|\\*\\*#' + id + ':\\*\\*' : '\\*\\*' + id + ':\\*\\*'

  return new RegExp(own, 'i').test(haystack)
}

function agentRefs(agent) {
  return agent.refs?.length ? agent.refs : [agent.ref].filter(Boolean)
}

function withPr(agent, url) {
  const prs = agent.prs ?? (agent.pr ? [agent.pr] : [])

  return { ...agent, pr: url, prs: prs.includes(url) ? prs : [...prs, url] }
}

export function attachPr(runs, { agentId, haystack, url }) {
  const mentioned = agent => agentRefs(agent).filter(ref => mentions(haystack, ref))
  const byRef = (list, agent) => {
    const refs = mentioned(agent)

    return refs.length === 0 ? list : list.map(run => (run.agents.some(one => one.id === agent.id) ? { ...run, prsByRef: { ...run.prsByRef, ...Object.fromEntries(refs.map(ref => [ref, url])) } } : run))
  }

  if (agentId && hasAgent(runs, agentId)) {
    const agent = runs.flatMap(run => run.agents).find(one => one.id === agentId)

    return byRef(updateAgent(runs, agentId, one => withPr(one, url)), agent)
  }

  const matches = agent => mentioned(agent).length > 0
  const run = [...runs].reverse().find(one => one.agents.some(matches))

  if (!run) return runs

  const agent = run.agents.find(matches)

  const shipped = runRefsOf(run).filter(ref => isShippedWith(haystack, ref))
  const linked = byRef(updateAgent(runs, agent.id, one => withPr(one, url)), agent)

  return linked.map(one => (one.runId === run.runId ? { ...one, prsByRef: { ...one.prsByRef, ...Object.fromEntries(shipped.map(ref => [ref, url])) } } : one))
}

function runRefsOf(run) {
  return [...new Set(run.agents.flatMap(agentRefs))]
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
    ...run.agents.map(agent => '  ' + [agentName(agent), agentSummary(agent), agent.status === 'running' ? (agent.step === agent.phase ? null : agent.step) : agent.outcome ?? agent.step, ...(agent.prs ?? [agent.pr])].filter(Boolean).join(' — ')),
  ].join('\n')).join('\n\n')
}
