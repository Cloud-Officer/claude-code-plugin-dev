#!/usr/bin/env node
'use strict'

const { runHook } = require('./lib/hook-io.js')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { runners, parse } = require('./run-guard.js')
const { stripHeredocs } = require('./lib/heredoc.js')

const ID = /^[A-Za-z0-9_-]{1,128}$/
const STATE_TTL_MS = 12 * 60 * 60 * 1000
const MAX_FAILURES = 3
const NEW_BRANCH = /\bgit\s+(?:-C\s+\S+\s+)?(?:(?:checkout\s+-b|switch\s+-c)\s|(?:checkout|switch)\s+(?:issue-\d+|[A-Z][A-Z0-9]*-\d+)(?=\s|$))/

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

function fresh() {
  return { runs: {} }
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

function inspect(dir, deps) {
  try {
    const status = deps.git(dir, ['status', '--porcelain', '-uall'])
    const top = deps.git(dir, ['rev-parse', '--show-toplevel']).trim()
    const untracked = status.split('\n').filter(l => l.startsWith('??')).map(l => {
      const stat = fs.statSync(path.join(top, l.slice(3)), { throwIfNoEntry: false })
      return l + ':' + (stat ? stat.size + ':' + stat.mtimeMs : '')
    })
    return crypto.createHash('sha256').update([top, deps.git(dir, ['rev-parse', 'HEAD']), deps.git(dir, ['diff', 'HEAD']), status, ...untracked].join('\0')).digest('hex')
  } catch {
    return null
  }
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

function recordRun(input, state, deps) {
  const command = input.tool_input?.command
  const found = runners(command).filter(item => !item.git)
  if (!found.length) return []

  const messages = []
  const hash = inspect(commandDir(command, input.cwd), deps)
  const code = exitCode(input)
  const background = input.tool_input?.run_in_background === true

  if (code === 124 || code === 137) messages.push('A run hit its hard limit and was killed (rc=' + code + '). Tell the user which command it was. Find out why from the saved log before running anything again, and do not state a cause you have not checked.')

  for (const key of new Set(found.map(item => item.key))) {
    const label = key.replace(/[`\\\p{Cc}]+/gu, ' ').slice(0, 120)
    const last = state.runs[key] ?? { failures: 0 }
    const failures = background ? last.failures : code === 0 ? 0 : last.failures + 1

    if (hash && last.hash === hash && last.repeatTold !== hash) {
      messages.push('No progress: `' + label + '` ran again and no file changed since its previous run. Read the saved log instead of running it again.')
      last.repeatTold = hash
    }
    if (failures === MAX_FAILURES) messages.push('No progress: `' + label + '` failed ' + MAX_FAILURES + ' times in a row. Stop this approach, tell the user what fails, and either change approach or report it as the blocker.')

    state.runs[key] = { ...last, failures, hash: hash ?? null }
  }

  return messages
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
    save(file, fresh(), deps)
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

  if (!state && input.agent_id !== undefined && input.agent_id !== null) {
    if (!load(statePath({ session_id: input.session_id }, deps), deps)?.batch) return null
    state = fresh()
  }
  if (!state || state.batch) return null

  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return null

  if (event === 'PostToolUse' && opensPr(input)) {
    fs.rmSync(file, { force: true })
    return null
  }
  if (event === 'PostToolUse' && input.agent_id !== undefined && input.agent_id !== null && input.tool_name === 'Bash' && NEW_BRANCH.test(stripHeredocs(String(input.tool_input?.command ?? '')))) {
    save(file, fresh(), deps)
    return null
  }
  if (input.tool_name !== 'Bash') return null

  const messages = recordRun(input, state, deps)
  save(file, state, deps)

  return messages.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: 'work-issue progress check (co-dev hook). ' + messages.join(' ') } } : null
}

if (require.main === module) {
  runHook(decide)
}

module.exports = { decide, exitCode, isWorkIssue }
