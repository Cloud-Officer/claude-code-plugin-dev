#!/usr/bin/env node
'use strict'

const { runHook } = require('./lib/hook-io.js')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { runners, parse, stripHeredocs } = require('./run-guard.js')

const ID = /^[A-Za-z0-9_-]{1,128}$/
const STATE_TTL_MS = 12 * 60 * 60 * 1000
const MIN = 60 * 1000
const BUDGETS = [
  { name: 'small', maxEdits: 5, warn: 20 * MIN, stop: 40 * MIN },
  { name: 'medium', maxEdits: 20, warn: 25 * MIN, stop: 45 * MIN },
  { name: 'large', maxEdits: Infinity, warn: 40 * MIN, stop: 60 * MIN },
]
const MOBILE_FACTOR = 1.5
const PROOF_ALLOWANCE = 10 * MIN
const PROOF_SCRIPT = /work-issue\/scripts\/proof\.js\b/
const DEVICE_COMMAND = /(?:^|[\s;&|(])(?:adb|emulator|xcrun\s+simctl)\s/
const VERIFY_FLOOR_MS = 5 * MIN
const VERIFY_RATIO = 3
const MAX_FAILURES = 3
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode'])
const NEW_BRANCH = /\bgit\s+(?:-C\s+\S+\s+)?(?:checkout\s+-b|switch\s+-c)\s/
const MOBILE_FILE = /^(?:gradlew|settings\.gradle(?:\.kts)?|Package\.swift|.*\.xcodeproj|.*\.xcworkspace)$/

function defaults() {
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache')
  return {
    env: process.env,
    now: Date.now(),
    stateDir: path.join(cacheHome, 'co-dev', 'work-budget'),
    git: (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, maxBuffer: 32 * 1024 * 1024 }),
  }
}

function statePath(input, deps) {
  const session = String(input?.session_id ?? '')
  const agent = input?.agent_id === undefined || input.agent_id === null ? null : String(input.agent_id)
  if (!ID.test(session) || (agent !== null && !ID.test(agent))) return null
  return path.join(deps.stateDir, session + (agent === null ? '' : '.' + agent) + '.json')
}

function load(file, deps) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'))
    return deps.now - state.touched < STATE_TTL_MS ? state : null
  } catch {
    return null
  }
}

function save(file, state, deps) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temp, JSON.stringify({ ...state, touched: deps.now }), { mode: 0o600 })
  fs.renameSync(temp, file)
}

function clear(input, deps) {
  let names = []
  try {
    names = fs.readdirSync(deps.stateDir)
  } catch {
    return
  }
  for (const name of names) {
    const file = path.join(deps.stateDir, name)
    const expired = deps.now - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? deps.now) > STATE_TTL_MS
    if (expired || name.startsWith(String(input.session_id) + '.')) fs.rmSync(file, { force: true })
  }
}

function clearAgents(input, deps) {
  let names = []
  try {
    names = fs.readdirSync(deps.stateDir)
  } catch {
    return
  }
  for (const name of names) {
    if (name.startsWith(String(input.session_id) + '.')) fs.rmSync(path.join(deps.stateDir, name), { force: true })
  }
}

function isMobile(cwd) {
  try {
    return fs.readdirSync(cwd).some(name => MOBILE_FILE.test(name))
  } catch {
    return false
  }
}

function fresh(input, deps) {
  return { started: deps.now, waited: 0, idleSince: null, edits: 0, verify: 0, proofMs: 0, mobile: isMobile(input.cwd || '.'), runs: {}, told: {} }
}

function isWorkIssue(name) {
  return /^\/?(?:[\w-]+:)?work-issue$/.test(String(name ?? '').trim())
}

function launchesWorkIssue(toolInput) {
  return /name:\s*['"]work-issue-parallel['"]/.test(String(toolInput?.script ?? '')) || toolInput?.name === 'work-issue-parallel'
}

function commandDir(command, cwd) {
  const first = parse(String(command ?? ''))[0]?.[0]?.tokens ?? []
  return first[0] === 'cd' && first[1] && !/[$~`*]/.test(first[1]) ? path.resolve(cwd || '/', first[1]) : cwd
}

function changedFiles(dir, untracked, deps) {
  try {
    const base = deps.git(dir, ['merge-base', 'HEAD', 'origin/HEAD']).trim()
    return new Set([...deps.git(dir, ['diff', '--name-only', base]).split('\n').filter(Boolean), ...untracked]).size
  } catch {
    return null
  }
}

function inspect(dir, deps) {
  try {
    const status = deps.git(dir, ['status', '--porcelain', '-uall'])
    const top = deps.git(dir, ['rev-parse', '--show-toplevel']).trim()
    const untracked = status.split('\n').filter(l => l.startsWith('??')).map(l => {
      const stat = fs.statSync(path.join(top, l.slice(3)), { throwIfNoEntry: false })
      return l + ':' + (stat ? stat.size + ':' + stat.mtimeMs : '')
    })
    const hash = crypto.createHash('sha256').update([top, deps.git(dir, ['rev-parse', 'HEAD']), deps.git(dir, ['diff', 'HEAD']), status, ...untracked].join('\0')).digest('hex')

    const changed = changedFiles(dir, untracked, deps) ?? status.split('\n').filter(Boolean).length
    return { hash, changed }
  } catch {
    return null
  }
}

function budgetFor(state) {
  const size = Math.max(state.edits, state.changed ?? 0)
  const row = BUDGETS.find(b => size <= b.maxEdits)
  const factor = state.mobile ? MOBILE_FACTOR : 1
  const extra = state.proof ? PROOF_ALLOWANCE : 0
  return { name: row.name, warn: row.warn * factor + extra, stop: row.stop * factor + extra }
}

function outputText(input) {
  const response = input.tool_response
  const text = typeof response === 'string' ? response : [response?.stdout, response?.stderr].filter(Boolean).join('\n')
  return text + '\n' + String(input.error ?? '')
}

function exitCode(input) {
  const codes = [...outputText(input).matchAll(/(?:^|\s)rc=(\d{1,3})\b/g)].map(m => Number(m[1]))
  if (codes.length) return codes.find(c => c !== 0) ?? 0
  return input.hook_event_name === 'PostToolUseFailure' ? 1 : 0
}

function minutes(ms) {
  return Math.round(ms / MIN)
}

function recordRun(input, state, deps) {
  const command = input.tool_input?.command
  const found = runners(command).filter(item => !item.git)
  if (!found.length) return []

  const messages = []
  const tree = inspect(commandDir(command, input.cwd), deps)
  const code = exitCode(input)
  const background = input.tool_input?.run_in_background === true
  state.verify += Number(input.duration_ms) > 0 ? Number(input.duration_ms) : 0
  if (tree) state.changed = tree.changed

  if (code === 124 || code === 137) messages.push('A run hit its hard time limit and was killed (rc=' + code + '). Tell the user which command and how long it ran. Find out why from the saved log before running anything again, and do not state a cause you have not checked.')

  for (const key of new Set(found.map(item => item.key))) {
    const last = state.runs[key] ?? { failures: 0 }
    const failures = background ? last.failures : code === 0 ? 0 : last.failures + 1

    if (tree && last.hash === tree.hash && last.repeatTold !== tree.hash) {
      messages.push('No progress: `' + key + '` ran again and no file changed since its previous run. Read the saved log instead of running it again.')
      last.repeatTold = tree.hash
    }
    if (failures === MAX_FAILURES) messages.push('No progress: `' + key + '` failed ' + MAX_FAILURES + ' times in a row. Stop this approach, tell the user what fails, and either change approach or report it as the blocker.')

    state.runs[key] = { ...last, failures, hash: tree?.hash ?? null }
  }

  return messages
}

function checkClock(state, deps) {
  const elapsed = deps.now - state.started - state.waited
  const budget = budgetFor(state)
  const facts = minutes(elapsed) + ' min spent, ' + minutes(state.verify) + ' of them in test, lint or build commands' + (state.proofMs ? ' and ' + minutes(state.proofMs) + ' in visual proof commands' : '') + ', for a ' + budget.name + ' change (' + Math.max(state.edits, state.changed ?? 0) + ' edits)'

  if (elapsed >= budget.stop && !state.told.stop) {
    state.told.stop = true
    state.told.warn = true
    return ['Time budget reached: ' + facts + '. Stop verifying locally. If the targeted tests pass, open the PR now, let CI decide, and list what was not run locally. If they do not pass, stop and report the blocker (`success:false` with `block_reason` in a batch). Never waive the tests gate.']
  }
  if (elapsed >= budget.warn && !state.told.warn) {
    state.told.warn = true
    return ['Time warning: ' + facts + '; the limit is ' + minutes(budget.stop) + ' min. Tell the user in one line what is slow and why. Run no more full suites or repeat lint runs: use targeted tests and leave the rest to CI.']
  }
  if (state.verify > VERIFY_FLOOR_MS && state.verify > VERIFY_RATIO * (elapsed - state.verify) && !state.told.ratio) {
    state.told.ratio = true
    return ['No progress: verification is taking most of the time (' + facts + '). Use targeted tests only and leave the full suite to CI.']
  }
  return []
}

function endWait(state, deps) {
  if (state.idleSince === null) return
  state.waited += Math.max(0, deps.now - state.idleSince)
  state.idleSince = null
}

function opensPr(input) {
  if (/^mcp__.*github__create_pull_request$/.test(input.tool_name)) return true
  return input.tool_name === 'Bash' && /\bgh pr create\b/.test(stripHeredocs(String(input.tool_input?.command ?? '')))
}

function decide(input, deps = defaults()) {
  if (String(deps.env.CO_DEV_WORK_BUDGET || '').toLowerCase() === 'off') return null

  const event = input?.hook_event_name
  const file = statePath(input, deps)
  if (!file) return null

  if (event === 'SessionEnd') {
    clear(input, deps)
    return null
  }

  const startsHere = (event === 'PreToolUse' && input.tool_name === 'Skill' && isWorkIssue(input.tool_input?.skill)) ||
    (event === 'UserPromptExpansion' && isWorkIssue(input.command_name))
  if (startsHere) {
    if (input.agent_id === undefined || input.agent_id === null) clearAgents(input, deps)
    save(file, fresh(input, deps), deps)
    return null
  }

  let state = load(file, deps)

  if (event === 'PreToolUse' && input.tool_name === 'Workflow' && launchesWorkIssue(input.tool_input)) {
    clearAgents(input, deps)
    save(file, { batch: true }, deps)
    return null
  }

  if (state?.batch && event === 'PostToolUse' && opensPr(input)) {
    clearAgents(input, deps)
    fs.rmSync(file, { force: true })
    return null
  }

  if (event === 'SubagentStop') {
    if (state && !state.batch && typeof state.ended !== 'number') {
      endWait(state, deps)
      state.ended = deps.now
      save(file, state, deps)
    }
    return null
  }

  if (!state && input.agent_id !== undefined && input.agent_id !== null) {
    if (!load(statePath({ session_id: input.session_id }, deps), deps)?.batch) return null
    state = fresh(input, deps)
    state.started -= Math.max(0, Number(input.duration_ms) || 0)
  }
  if (!state || state.batch || typeof state.ended === 'number') return null

  if (event === 'Stop') {
    const running = Array.isArray(input.background_tasks) && input.background_tasks.some(task => task?.status === 'running')
    if (!running && state.idleSince === null) state.idleSince = deps.now
    save(file, state, deps)
    return null
  }

  if (event === 'PreToolUse') {
    if (!WAITING_TOOLS.has(input.tool_name)) return null
    state.idleSince = state.idleSince ?? deps.now
    save(file, state, deps)
    return null
  }

  endWait(state, deps)

  if (event === 'UserPromptSubmit') {
    save(file, state, deps)
    return null
  }
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return null

  if (event === 'PostToolUse' && opensPr(input)) {
    fs.rmSync(file, { force: true })
    return null
  }
  if (event === 'PostToolUse' && input.agent_id !== undefined && input.agent_id !== null && input.tool_name === 'Bash' && NEW_BRANCH.test(stripHeredocs(String(input.tool_input?.command ?? '')))) {
    save(file, fresh(input, deps), deps)
    return null
  }
  if (event === 'PostToolUse' && EDIT_TOOLS.has(input.tool_name)) state.edits++
  const command = String(input.tool_input?.command ?? '')
  if (input.tool_name === 'Bash' && PROOF_SCRIPT.test(command)) state.proof = true
  if (input.tool_name === 'Bash' && (PROOF_SCRIPT.test(command) || DEVICE_COMMAND.test(stripHeredocs(command)))) state.proofMs = (state.proofMs ?? 0) + Math.max(0, Number(input.duration_ms) || 0)

  const messages = [...(input.tool_name === 'Bash' ? recordRun(input, state, deps) : []), ...checkClock(state, deps)]
  save(file, state, deps)

  return messages.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: 'work-issue time budget (co-dev hook). ' + messages.join(' ') } } : null
}

if (require.main === module) {
  runHook(decide)
}

module.exports = { decide, budgetFor, exitCode, isWorkIssue }
