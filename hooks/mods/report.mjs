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
