const MIN = 60 * 1000
const STATE_TTL_MS = 12 * 60 * 60 * 1000
const MOBILE_FACTOR = 1.5
const PROOF_ALLOWANCE = 10 * MIN
const QUIET_MS = 30 * MIN
const ID = /^[A-Za-z0-9_-]{1,128}$/

export const BUDGETS = [
  { name: 'small', maxEdits: 5, warn: 20 * MIN, stop: 40 * MIN },
  { name: 'medium', maxEdits: 20, warn: 25 * MIN, stop: 45 * MIN },
  { name: 'large', maxEdits: Infinity, warn: 40 * MIN, stop: 60 * MIN },
]

export function budgetFor(state) {
  const size = Math.max(state.edits ?? 0, state.changed ?? 0)
  const row = BUDGETS.find(b => size <= b.maxEdits)
  const factor = state.mobile ? MOBILE_FACTOR : 1
  const extra = state.proof ? PROOF_ALLOWANCE : 0

  return { name: row.name, warn: row.warn * factor + extra, stop: row.stop * factor + extra }
}

export function stateDir(env) {
  const cacheHome = env.XDG_CACHE_HOME || (env.HOME ? env.HOME + '/.cache' : null)

  return cacheHome ? cacheHome + '/co-dev/work-budget' : null
}

export function isLive(state, now) {
  return state !== null && typeof state === 'object' && typeof state.touched === 'number' && now - state.touched < STATE_TTL_MS
}

export function endOf(state, now) {
  if (typeof state.ended === 'number') return state.ended

  return typeof state.touched === 'number' && now - state.touched > QUIET_MS ? state.touched : null
}

export function elapsed(state, now) {
  const until = endOf(state, now) ?? now
  const idle = typeof state.idleSince === 'number' ? Math.max(0, until - state.idleSince) : 0

  return Math.max(0, until - state.started - (state.waited ?? 0) - idle)
}

function minutes(ms) {
  return Math.round(ms / MIN)
}

function clock(state, now) {
  const budget = budgetFor(state)
  const spent = elapsed(state, now)
  const size = Math.max(state.edits ?? 0, state.changed ?? 0)
  const mark = spent >= budget.stop ? ' · budget reached' : spent >= budget.warn ? ' · past the ' + minutes(budget.warn) + ' min warning' : ''

  return { ratio: spent / budget.stop, text: minutes(spent) + ' / ' + minutes(budget.stop) + ' min (' + budget.name + ' change, ' + size + (size === 1 ? ' edit' : ' edits') + ')' + mark }
}

export function sessionFiles(session, names) {
  if (!ID.test(String(session))) return { main: null, agents: [] }

  const prefix = session + '.'

  return {
    main: names.includes(session + '.json') ? session + '.json' : null,
    agents: names.filter(name => name.startsWith(prefix) && name.endsWith('.json') && ID.test(name.slice(prefix.length, -5))),
  }
}

export function statusText(main, agents, now) {
  if (!isLive(main, now)) return undefined

  if (main.batch === true) {
    const live = agents.filter(state => isLive(state, now) && typeof state.started === 'number')

    if (live.length === 0) return 'work-issue batch: starting'

    const running = live.filter(state => endOf(state, now) === null)
    const done = live.length - running.length

    if (running.length === 0) return 'work-issue batch: ' + done + ' done, longest ' + minutes(Math.max(...live.map(state => elapsed(state, now)))) + ' min'

    const slowest = running.map(state => clock(state, now)).sort((a, b) => b.ratio - a.ratio)[0]

    return 'work-issue batch: ' + running.length + ' running' + (done ? ', ' + done + ' done' : '') + ', slowest ' + slowest.text
  }

  if (typeof main.started !== 'number') return undefined

  return 'work-issue: ' + clock(main, now).text
}
