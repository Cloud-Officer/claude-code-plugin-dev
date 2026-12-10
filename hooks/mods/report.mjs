export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info']

function cells(line) {
  const trimmed = line.trim()

  if (!trimmed.startsWith('|')) return null

  return trimmed.replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim())
}

function plain(cell) {
  return cell.toLowerCase().replace(/[^a-z]/g, '')
}

function isSeparator(row) {
  return row !== null && row.length > 0 && row.every(cell => /^:?-{3,}:?$/.test(cell))
}

function severityTable(lines, start) {
  const header = cells(lines[start])
  const severity = header.findIndex(cell => ['sev', 'severity'].includes(plain(cell)))
  const count = header.findIndex(cell => plain(cell) === 'count')
  const counts = Object.fromEntries(SEVERITIES.map(level => [level, 0]))
  let rows = 0

  for (let i = start + 2; i < lines.length; i++) {
    const row = cells(lines[i])

    if (row === null) break

    const level = plain(row[severity] ?? '')

    if (!SEVERITIES.includes(level)) continue

    const amount = count === -1 ? 1 : Number.parseInt(String(row[count]).replace(/[^\d]/g, ''), 10)
    counts[level] += Number.isFinite(amount) ? amount : 0
    rows++
  }

  return rows === 0 ? null : counts
}

export function findReport(text) {
  const lines = String(text ?? '').split('\n')

  for (let i = 0; i + 1 < lines.length; i++) {
    const header = cells(lines[i])

    if (header === null || !isSeparator(cells(lines[i + 1]))) continue
    if (!header.some(cell => ['sev', 'severity'].includes(plain(cell)))) continue

    const counts = severityTable(lines, i)

    if (counts !== null) return counts
  }

  return null
}

export function headline(counts) {
  const parts = SEVERITIES.filter(level => counts[level] > 0).map(level => counts[level] + ' ' + level[0].toUpperCase() + level.slice(1))
  const total = SEVERITIES.reduce((sum, level) => sum + counts[level], 0)

  return total + (total === 1 ? ' finding' : ' findings') + (parts.length ? ': ' + parts.join(' · ') : '')
}

function tables(lines) {
  const found = []

  for (let i = 0; i + 1 < lines.length; i++) {
    const header = cells(lines[i])

    if (header === null || !isSeparator(cells(lines[i + 1]))) continue

    const rows = []

    for (let j = i + 2; j < lines.length && cells(lines[j]) !== null; j++) rows.push(cells(lines[j]))
    found.push({ header: header.map(plain), rows })
  }

  return found
}

const VERDICTS = [['yes', 'Yes'], ['no', 'No'], ['cantconfirm', "Can't confirm"]]

function verdicts(lines) {
  for (const table of tables(lines)) {
    const merge = table.header.indexOf('merge')

    if (merge < 0 || !table.header.includes('pr')) continue

    const counts = Object.fromEntries(VERDICTS.map(([key]) => [key, 0]))

    for (const row of table.rows) {
      const key = plain(row[merge] ?? '')

      if (key in counts) counts[key]++
    }

    const total = Object.values(counts).reduce((sum, n) => sum + n, 0)

    if (total > 0) return 'Review · ' + total + (total === 1 ? ' PR: ' : ' PRs: ') + VERDICTS.filter(([key]) => counts[key] > 0).map(([key, label]) => counts[key] + ' ' + label).join(' · ')
  }

  return null
}

function audit(text) {
  const count = pattern => Number.parseInt(pattern.exec(text)?.[1] ?? '', 10)
  const verified = count(/✓ Verified[^:\n]*:\s*(\d+)/)
  const not = count(/✗ Not verified[^:\n]*:\s*(\d+)/)

  if (!Number.isFinite(verified) || !Number.isFinite(not)) return null

  const skipped = [...text.matchAll(/— Skipped[^:\n]*:\s*(\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0)
  const errored = count(/⚠ Errored[^:\n]*:\s*(\d+)/)
  const parts = [verified + ' verified', not + ' not verified', ...(skipped ? [skipped + ' skipped'] : []), ...(errored > 0 ? [errored + ' errored'] : [])]

  return 'Resolved issues · ' + parts.join(' · ')
}

function saving(lines) {
  for (const table of tables(lines)) {
    const row = table.rows.find(one => /^verified recurring saving/i.test(String(one[0] ?? '')))

    if (row && row[1]) return row[1].replace(/\*/g, '').trim()
  }

  return null
}

export function cardTitle(text) {
  const raw = String(text ?? '')
  const lines = raw.split('\n')
  const counts = findReport(raw)

  if (counts !== null) {
    const found = saving(lines)

    return 'Report · ' + headline(counts) + (found ? ' · saving ' + found : '')
  }

  return verdicts(lines) ?? audit(raw)
}
