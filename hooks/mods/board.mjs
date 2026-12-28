export const TOOL = 'progress_board'
export const TOOL_ID = 'mcp__co-dev__progress_board'
export const FAILURE_CLASSES = ['linter', 'dependency-update', 'pr-ci', 'repo-state']
export const STATUSES = ['pending', 'running', 'linter-retry', 'pr-open', 'ci-retry-rerun', 'ci-retry-lintfix', 'done', 'blocked', 'question', 'failed', ...FAILURE_CLASSES.map(c => 'failed: ' + c), 'timed-out']

export const DESCRIPTION = [
  'Shows a long skill\'s progress board (its waves, sections or items and each status) above the prompt and in /co-dev-runs.',
  'Call with action "set" before any work starts, then action "update" on every status change.',
  'Use "blocked" for an item that cannot go on and "question" for one waiting on the user.',
].join(' ')

const ITEM = { type: 'object', properties: { name: { type: 'string' }, status: { type: 'string', enum: STATUSES } } }

export const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['set', 'update'], description: 'set: replace the board (every item starts pending unless given a status). update: change the status of named items.' },
    title: { type: 'string', description: 'Board heading, such as the skill and what it runs on (set only).' },
    items: { type: 'array', description: 'Flat list of items when there are no waves or sections (set only).', items: { ...ITEM, required: ['name'] } },
    groups: {
      type: 'array',
      description: 'Waves or sections in display order (set only).',
      items: { type: 'object', properties: { title: { type: 'string' }, deps: { type: 'array', items: { type: 'string' } }, items: { type: 'array', items: { ...ITEM, required: ['name'] } } }, required: ['items'] },
    },
    updates: { type: 'array', description: 'Status changes to apply in order (update only).', items: { ...ITEM, required: ['name', 'status'] } },
  },
  required: ['action'],
}

const isStatus = value => typeof value === 'string' && STATUSES.includes(value)
const isName = value => typeof value === 'string' && value.trim() !== ''
const field = (value, key) => (typeof value === 'object' && value !== null ? value[key] : undefined)
const nameOf = value => (typeof value === 'string' ? value : field(value, 'name') ?? field(value, 'label') ?? field(value, 'id'))

function asList(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string') return []

  try {
    const parsed = JSON.parse(value)

    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function parseInput(e) {
  if (e.action === 'set') {
    if (!isName(e.title)) return 'set needs a title'

    const groups = []
    const seen = new Set()

    const listed = asList(e.groups)

    for (const raw of listed.length > 0 ? listed : [{ items: e.items }]) {
      const items = []

      for (const item of asList(field(raw, 'items'))) {
        const name = nameOf(item)
        const status = field(item, 'status') ?? 'pending'

        if (!isName(name)) return 'every item needs a name'
        if (seen.has(name)) return 'duplicate item: ' + name
        if (!isStatus(status)) return 'unknown status for ' + name + ': ' + String(status)
        seen.add(name)
        items.push({ name, status })
      }

      const title = field(raw, 'title')
      const deps = asList(field(raw, 'deps')).filter(isName)
      groups.push({ ...(isName(title) ? { title } : {}), ...(deps.length > 0 ? { deps } : {}), items })
    }

    if (seen.size === 0) return 'set needs at least one item, as items: [{"name": "web"}]'

    return { action: 'set', title: e.title, groups }
  }

  if (e.action === 'update') {
    const updates = []

    for (const raw of asList(e.updates)) {
      const name = nameOf(raw)
      const status = field(raw, 'status')

      if (!isName(name)) return 'every update needs a name'
      if (!isStatus(status)) return 'unknown status for ' + name + ': ' + String(status)
      updates.push({ name, status })
    }

    if (updates.length === 0) return 'update needs at least one entry, as updates: [{"name": "web", "status": "done"}]'

    return { action: 'update', updates }
  }

  return 'action must be set or update'
}

export function applyUpdates(board, updates) {
  const names = new Set(board.groups.flatMap(g => g.items.map(i => i.name)))
  const unknown = updates.find(u => !names.has(u.name))

  if (unknown) return 'not on the board: ' + unknown.name + '; the items are: ' + [...names].join(', ')

  const last = new Map(updates.map(u => [u.name, u.status]))

  return { ...board, groups: board.groups.map(g => ({ ...g, items: g.items.map(i => ({ ...i, status: last.get(i.name) ?? i.status })) })) }
}

export function boardLines(board) {
  const width = Math.max(...board.groups.flatMap(g => g.items.map(i => i.status.length + 2)))
  const lines = [{ kind: 'title', text: board.title }, { kind: 'rule', text: '='.repeat(board.title.length) }]

  board.groups.forEach((g, index) => {
    if (index > 0) lines.push({ kind: 'blank', text: '' })
    if (g.title) lines.push({ kind: 'group', text: g.title + (g.deps?.length ? ' (deps: ' + g.deps.join(', ') + ')' : '') })
    for (const item of g.items) lines.push({ kind: 'item', text: '  ' + ('[' + item.status + ']').padEnd(width) + '  ' + item.name, status: item.status })
  })

  return lines
}

export function boardText(board) {
  return boardLines(board).map(l => l.text).join('\n')
}

export function statusColor(status) {
  if (status === 'done') return 'success'
  if (status.startsWith('failed') || status === 'blocked') return 'error'
  if (status === 'timed-out' || status === 'question' || status.includes('retry')) return 'warning'
  if (status === 'running' || status === 'pr-open') return 'suggestion'

  return undefined
}

export function boardItems(board) {
  return board === null ? [] : board.groups.flatMap(g => g.items)
}

export function isSettled(status) {
  return status === 'done' || status.startsWith('failed') || status === 'timed-out'
}

export function isBoardActive(board) {
  return boardItems(board).some(item => !isSettled(item.status))
}
