import { boardItems } from './board.mjs'
import { reviewOf, reviewState } from './reviews.mjs'
import { agentName, issueResult, visible } from './runs.mjs'

export const GATES = [
  ['design', 'Design'],
  ['challenge', 'Challenge'],
  ['implement', 'Implement'],
  ['proof', 'Visual proof'],
  ['tests', 'Tests'],
  ['docs', 'Docs'],
  ['pr', 'PR'],
  ['review', 'Review'],
]
export const MARKS = { done: '✓', running: '…', failed: '✗', question: '?', skipped: '–', pending: '·' }
export const NO_PROGRESS = 'work-issue progress check (co-dev hook).'

const TODO_GATES = [
  ['design', /\bdesign\b/i],
  ['challenge', /\bchallenge\b/i],
  ['implement', /\bimplement/i],
  ['tests', /\btests?\b/i],
  ['docs', /\bdocs?\b|documentation/i],
  ['proof', /visual proof/i],
  ['pr', /^(?!.*\breview\b).*(?:\bPR\b|pull request)/i],
  ['review', /\breview\b.*(?:\bPR\b|pull request)|code review/i],
]

function kindOf(agent) {
  return /^([\w-]+):/.exec(agent.label)?.[1] ?? null
}

function refsOfAgent(agent) {
  return agent.refs?.length ? agent.refs : [agent.ref].filter(Boolean)
}

export function runRefs(run) {
  const seen = []

  for (const agent of run.agents) for (const ref of refsOfAgent(agent)) if (!seen.includes(ref)) seen.push(ref)

  return seen
}

export function isIssueRun(run) {
  return run.agents.some(agent => ['design', 'challenge', 'impl'].includes(kindOf(agent)))
}

function agentState(agent) {
  if (agent === undefined) return null
  if (agent.status === 'running') return 'running'
  if (agent.outcome?.startsWith('question:')) return 'question'

  return agent.status === 'done' ? 'done' : 'failed'
}

function resultOf(run, ref) {
  return run.results?.[ref] ?? run.agents.map(agent => agent.results?.[ref]).find(Boolean) ?? null
}

function prOf(run, ref) {
  if (run.prsByRef?.[ref]) return run.prsByRef[ref]

  const single = run.agents.find(agent => kindOf(agent) === 'impl' && refsOfAgent(agent).length === 1 && refsOfAgent(agent)[0] === ref)
  const prs = single?.prs ?? (single?.pr ? [single.pr] : [])

  return prs.at(-1) ?? null
}

export function reviewFor(run, ref, reviews) {
  const pr = prOf(run, ref)

  return pr ? reviewOf(reviews, pr) : null
}

export function gatesOf(run, ref, reviews = []) {
  const find = kind => [...run.agents].reverse().find(agent => kindOf(agent) === kind && refsOfAgent(agent).includes(ref))
  const impl = find('impl')
  const result = resultOf(run, ref)
  const started = impl !== undefined || result !== null
  const design = agentState(find('design')) ?? (started ? 'done' : 'pending')
  const challenge = agentState(find('challenge')) ?? (started ? 'skipped' : 'pending')
  const settled = result !== null || (impl !== undefined && impl.status !== 'running')
  let implement = result?.question ? 'question' : result !== null ? (result.ok ? 'done' : 'failed') : agentState(impl) ?? 'pending'

  if (implement === 'done' && result === null && impl?.outcome?.startsWith('blocked')) implement = 'failed'

  const check = flag => (!settled ? 'pending' : flag ? 'done' : implement === 'done' ? 'failed' : 'skipped')
  const pr = prOf(run, ref)
  const proof = run.proofs?.includes(ref) || result?.proof === 'checked' ? 'done' : result !== null && result.ok && result.proof === 'none' ? 'skipped' : 'pending'

  const hasNoPr = implement === 'failed' || [design, challenge, implement].includes('question')

  return {
    design,
    challenge,
    implement,
    proof,
    tests: check(result?.tests),
    docs: check(result?.docs),
    pr: pr ? 'done' : hasNoPr ? 'skipped' : 'pending',
    review: pr ? reviewState(reviewFor(run, ref, reviews)) : hasNoPr ? 'skipped' : 'pending',
  }
}

export function refState(run, ref) {
  const gates = gatesOf(run, ref)
  const pr = prOf(run, ref)

  if (pr) return 'PR #' + (/\/pull\/(\d+)/.exec(pr)?.[1] ?? pr)
  if ([gates.design, gates.challenge, gates.implement].includes('question')) return 'question'
  if (gates.implement === 'failed' || gates.design === 'failed' || gates.challenge === 'failed') return 'blocked'
  if (gates.implement === 'running') {
    const impl = run.agents.find(agent => kindOf(agent) === 'impl' && agent.status === 'running' && refsOfAgent(agent).includes(ref))

    return impl && (impl.ref === ref || refsOfAgent(impl).length === 1) ? impl.phase ?? 'implementing' : 'queued'
  }
  if (gates.implement === 'done') return 'ready'
  if (gates.challenge === 'running') return 'challenging'
  if (gates.design === 'running') return 'designing'

  return 'waiting'
}

function shortName(name) {
  return String(name ?? 'run').replace(/-(?:parallel|analyse)$/, '')
}

function isRunning(run) {
  return run.agents.some(agent => agent.status === 'running')
}

export function activeRun(runs) {
  return visible(runs).find(isRunning) ?? null
}

export function runBand(run) {
  if (isIssueRun(run)) {
    const refs = runRefs(run)
    const states = refs.map(ref => [ref, refState(run, ref)])
    const done = states.filter(([, state]) => ['ready', 'blocked', 'question'].includes(state) || state.startsWith('PR ')).length

    return [shortName(run.name) + ' · ' + done + '/' + refs.length + ' done', ...states.map(([ref, state]) => ref + ' ' + state)]
  }

  const done = run.agents.filter(agent => agent.status !== 'running').length

  return [shortName(run.name) + ' · ' + done + '/' + run.agents.length + ' done', ...run.agents.filter(agent => agent.status !== 'done').map(agent => agentName(agent) + ' ' + (agent.status === 'running' ? agent.phase ?? 'working' : agent.status))]
}

export function boardBand(board) {
  const items = boardItems(board)
  const done = items.filter(item => item.status === 'done').length

  return [board.title + ' · ' + done + '/' + items.length + ' done', ...items.filter(item => item.status !== 'done' && item.status !== 'pending').map(item => item.name + ' ' + item.status)]
}

export function todoGates(todos) {
  const found = TODO_GATES.map(([key, pattern]) => [key, todos.find(todo => pattern.test(todo.content))])

  if (found.filter(([, todo]) => todo).length < 3) return null

  return Object.fromEntries(found.map(([key, todo]) => [key, todo === undefined ? 'skipped' : todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'running' : 'pending']))
}

export function todoBand(todos) {
  const done = todos.filter(todo => todo.status === 'completed').length
  const current = todos.find(todo => todo.status === 'in_progress')

  return ['todo · ' + done + '/' + todos.length + ' done', ...(current ? [current.activeForm || current.content] : [])]
}

export function isTodoActive(todos) {
  return todos.length > 0 && todos.some(todo => todo.status !== 'completed')
}

export function fit(parts, width) {
  let line = parts[0] ?? ''

  for (let i = 1; i < parts.length; i++) {
    const next = line + ' · ' + parts[i]
    const rest = parts.length - i - 1
    const tail = rest > 0 ? ' · +' + rest : ''

    if ((next + tail).length > width) return (line + ' · +' + (parts.length - i)).slice(0, width)
    line = next
  }

  return line.slice(0, width)
}

export function counts(runs, board, prs) {
  const latest = visible(runs)[0] ?? null
  const states = latest && isIssueRun(latest) ? runRefs(latest).map(ref => refState(latest, ref)) : []
  const items = boardItems(board)

  return {
    prs: prs.length,
    blocked: states.filter(state => state === 'blocked').length + items.filter(item => item.status === 'blocked' || item.status.startsWith('failed')).length,
    questions: states.filter(state => state === 'question').length + items.filter(item => item.status === 'question').length,
  }
}

export function statusText({ prs, blocked, questions }) {
  if (prs + blocked + questions === 0) return undefined

  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many)

  return 'co-dev: ' + [plural(prs, 'PR opened', 'PRs opened'), plural(blocked, 'blocked', 'blocked'), plural(questions, 'question waiting', 'questions waiting')].join(' · ')
}

export function noProgress(text) {
  const raw = String(text ?? '')
  const at = raw.indexOf(NO_PROGRESS)

  if (at < 0) return []

  return raw.slice(at + NO_PROGRESS.length).split(/(?=No progress:|A run hit its hard limit)/).map(part => part.trim()).filter(Boolean).map(part => part.split(/(?<=\.)\s/)[0])
}

export function finalResults(text) {
  const raw = String(text ?? '')
  const start = raw.indexOf('{"defaultBranch"') >= 0 ? raw.indexOf('{"defaultBranch"') : raw.indexOf('{')

  if (start < 0 || !raw.includes('"results"')) return null

  for (let end = raw.lastIndexOf('}'); end > start; end = raw.lastIndexOf('}', end - 1)) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1))

      return Array.isArray(parsed?.results) ? parsed.results : null
    } catch {
      continue
    }
  }

  return null
}

export function applyFinal(runs, results) {
  const refs = results.map(one => String(one?.ref ?? '')).filter(Boolean)
  const target = [...runs].reverse().find(run => isIssueRun(run) && refs.some(ref => runRefs(run).includes(ref)))

  if (!target) return runs

  const map = Object.fromEntries(results.filter(one => one?.ref !== undefined && !one?.held).map(one => [String(one.ref), issueResult(one)]))

  return runs.map(run => (run === target ? { ...run, results: { ...run.results, ...map } } : run))
}

export function noteProof(runs, command) {
  const match = /proof\.js["']?\s+publish-(?:github\s+[^;&|]*--issue\s+(\d+)|jira\s+[^;&|]*--key\s+([A-Z][A-Z0-9]*-\d+))/.exec(String(command ?? ''))
  const ref = match ? match[1] ?? match[2] : null

  if (ref === null) return runs

  const target = [...runs].reverse().find(run => runRefs(run).includes(ref))

  return target ? runs.map(run => (run === target ? { ...run, proofs: [...new Set([...(run.proofs ?? []), ref])] } : run)) : runs
}
