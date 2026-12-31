#!/usr/bin/env node
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const SHA = /^[0-9a-f]{40}$/
const HEADER = '| PR | Ticket | Does the job? | Free of blockers? | Merge? |'
const MARKER = /<!-- co-dev:review-pr head=([0-9a-f]{40}) -->/
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])
const ITEM_STATUS = new Set(['met', 'not met', "can't tell", 'out of scope'])
const EARLIER_STATUS = new Set(['fixed', 'not fixed', 'withdrawn'])
const SEVERE = new Set(['data loss', 'security hole', 'outage'])
const TAG = /^(?:ticket T\d+|bug|conflict|CI)$/
const PROSE_REF = /[\w/-]+\.[A-Za-z]\w*:\d+/
const FIRST_STEPS = ['review', 'ticket', 'design', 'conventions', 'ci']
const FOLLOW_UP_STEPS = ['earlier', 'fix-diff', 'ci']
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const MAX_SHOULD_FIX = 8
const MIN_OPTIONS = 2
const MAX_OPTIONS = 4
const MAX_BUFFER = 256 * 1024 * 1024

function defaults() {
  const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER })
  return {
    git: args => run('git', args),
    gh: args => run('gh', args),
    now: () => new Date().toISOString(),
    stateDir: path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'co-dev', 'review-pr'),
  }
}

const isPr = id => /^\d+$/.test(id)
const isBranch = id => !isPr(id) && BRANCH.test(id) && !id.includes('..')
const headerFor = id => (isPr(id) ? HEADER : HEADER.replace('| PR |', '| Branch |'))

function attempt(fn, fallback = null) {
  try {
    return fn()
  } catch {
    return fallback
  }
}

function stateFile(deps, pr, name) {
  const repo = JSON.parse(deps.gh(['repo', 'view', '--json', 'nameWithOwner'])).nameWithOwner
  const key = crypto.createHash('sha256').update(repo.toLowerCase() + '#' + pr).digest('hex')
  return path.join(deps.stateDir, key, name + '.json')
}

function load(deps, pr, name) {
  return attempt(() => JSON.parse(fs.readFileSync(stateFile(deps, pr, name), 'utf8')))
}

function save(deps, pr, name, value) {
  const file = stateFile(deps, pr, name)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
}

function diffLines(deps, from, to) {
  const text = deps.git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', from, to])
  const lines = []
  let file = null
  let inHunk = false
  let next = 0
  let anchor = 0
  let removedOnly = false

  for (const line of text.split('\n')) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)

    if (line.startsWith('diff --git ')) {
      inHunk = false
      file = null
    } else if (hunk) {
      inHunk = true
      next = Number(hunk[1])
      removedOnly = hunk[2] === '0'
      anchor = removedOnly ? next + 1 : next
    } else if (!inHunk) {
      if (line.startsWith('--- a/')) file = line.slice(6).replace(/\t$/, '')
      if (line.startsWith('+++ b/')) file = line.slice(6).replace(/\t$/, '')
    } else if (line.startsWith('+')) {
      lines.push({ file, kind: '+', text: line.slice(1), at: next++ })
    } else if (line.startsWith('-')) {
      lines.push({ file, kind: '-', text: line.slice(1), at: anchor, removedOnly })
    }
  }

  return lines
}

function prDiff(deps, base, head) {
  return diffLines(deps, deps.git(['merge-base', base, head]).trim(), head)
}

function touchedLines(before, after, direct) {
  const id = l => JSON.stringify([l.file, l.kind, l.text])
  const seen = new Map()
  const touched = {}
  const mark = line => {
    touched[line.file] ??= new Set()
    touched[line.file].add(line.at)
    if (line.removedOnly) touched[line.file].add(Math.max(1, line.at - 1))
  }

  for (const line of before) seen.set(id(line), (seen.get(id(line)) ?? 0) + 1)

  for (const line of after) {
    const left = seen.get(id(line)) ?? 0

    if (left > 0) {
      seen.set(id(line), left - 1)
      continue
    }

    mark(line)
  }

  for (const line of direct) {
    if (line.kind === '-' && seen.get(id({ ...line, kind: '+' })) > 0) mark(line)
  }

  return Object.fromEntries(Object.entries(touched).map(([file, set]) => [file, [...set].sort((a, b) => a - b)]))
}

function postedReviews(view, viewer) {
  const author = view.author?.login
  const trusted = entry => {
    const login = entry.author?.login
    return Boolean(login) && (login === viewer || (login !== author && TRUSTED.has(entry.authorAssociation)))
  }
  const holdsReport = entry => entry.body?.includes(HEADER) && entry.body.includes('| ' + view.number + ' |')
  const posted = [
    ...(view.reviews ?? []).map(r => ({ entry: r, at: r.submittedAt, head: r.commit?.oid ?? MARKER.exec(r.body ?? '')?.[1] })),
    ...(view.comments ?? []).map(c => ({ entry: c, at: c.createdAt, head: MARKER.exec(c.body ?? '')?.[1] })),
  ]

  return posted.filter(p => p.at && SHA.test(p.head ?? '') && holdsReport(p.entry) && trusted(p.entry)).map(p => ({ source: 'GitHub', at: p.at, head: p.head, report: p.entry.body }))
}

function readTarget(id, deps) {
  if (isPr(id)) return JSON.parse(deps.gh(['pr', 'view', id, '--json', 'number,author,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,reviews,comments']))

  const base = deps.git(['symbolic-ref', 'refs/remotes/origin/HEAD']).trim()
  const baseRefName = base.replace('refs/remotes/origin/', '')
  deps.git(['fetch', '--quiet', 'origin', 'refs/heads/' + baseRefName])
  return { number: id, baseRefName, baseRefOid: deps.git(['rev-parse', base]).trim(), headRefOid: deps.git(['rev-parse', '--verify', 'refs/heads/' + id]).trim() }
}

function localReviews(id, view, deps) {
  const isIn = (commit, tip) => attempt(() => deps.git(['merge-base', '--is-ancestor', commit, tip])) !== null
  const isReviewOf = last => last && isIn(last.head, view.headRefOid) && !isIn(last.head, view.baseRefOid)
  const own = load(deps, id, 'last')
  if (!isPr(id)) return isReviewOf(own) ? [own] : []

  const branch = !view.isCrossRepository && isBranch(view.headRefName ?? '') ? load(deps, view.headRefName, 'last') : null
  return [own, isReviewOf(branch) ? branch : null].filter(Boolean)
}

function history(pr, options, deps) {
  const id = String(pr)
  const view = readTarget(id, deps)
  const head = view.headRefOid

  if (!SHA.test(head)) throw new Error('PR ' + pr + ' has no valid head commit')
  if (options.pushed && options.pushed !== head) throw new Error('GitHub does not show the pushed commit ' + options.pushed + ' on PR ' + pr + ' yet, only ' + head)

  if (isPr(id)) {
    deps.git(['fetch', '--quiet', 'origin', 'refs/pull/' + pr + '/head'])
    deps.git(['fetch', '--quiet', 'origin', 'refs/heads/' + view.baseRefName])
  }

  const viewer = isPr(id) ? attempt(() => deps.gh(['api', 'user', '--jq', '.login']).trim()) : null
  const known = options.fresh ? [] : [...postedReviews(view, viewer), ...localReviews(id, view, deps).map(local => ({ ...local, source: 'this machine' }))]
  const last = known.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]
  const state = { pr: isPr(id) ? Number(id) : id, head, base: view.baseRefOid, mode: last ? 'follow-up' : 'first' }

  if (last) {
    if (attempt(() => deps.git(['cat-file', '-e', last.head + '^{commit}'])) === null) attempt(() => deps.git(['fetch', '--quiet', 'origin', last.head]))

    state.reviewedHead = last.head
    state.sameHead = last.head === head
    state.source = last.source
    state.reviewedAt = last.at
    state.ticketItems = (last.report.match(/^- T\d+ /gm) ?? []).length
    state.touched = attempt(() => touchedLines(prDiff(deps, view.baseRefOid, last.head), prDiff(deps, view.baseRefOid, head), diffLines(deps, last.head, head)), {})
    state.report = last.report
    state.replies = [...(view.comments ?? []).map(c => ({ at: c.createdAt, c })), ...(view.reviews ?? []).map(r => ({ at: r.submittedAt, c: r }))]
      .filter(r => r.at && Date.parse(r.at) > Date.parse(last.at) && r.c.body)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
      .map(r => ({ author: r.c.author?.login, at: r.at, body: r.c.body }))
  }

  save(deps, pr, 'history', state)
  return state
}

const squash = text => String(text).replace(/\s+/g, ' ').trim()

function evidenceProblem(evidence, head, deps, files) {
  if (!SHA.test(head)) return 'the head is not a commit id'
  if (typeof evidence?.path !== 'string' || !Number.isInteger(evidence.line) || squash(evidence.quote ?? '').length < 3) return 'evidence needs path, line and a quote of that line'

  const ref = evidence.path + ':' + evidence.line

  if (!files.has(evidence.path)) files.set(evidence.path, attempt(() => deps.git(['show', head + ':' + evidence.path]).split('\n')))
  if (!files.get(evidence.path)) return ref + ' does not exist at the PR head'

  const line = files.get(evidence.path)[evidence.line - 1]
  return line !== undefined && squash(line).includes(squash(evidence.quote)) ? null : ref + ' does not contain the quoted text at the PR head'
}

function problems(findings, state, deps) {
  const out = []
  const files = new Map()
  const followUp = state.mode === 'follow-up'
  const list = name => (Array.isArray(findings[name]) ? findings[name] : [])
  const [items, earlier, fixes, shouldFix] = ['items', 'earlier', 'fixes', 'shouldFix'].map(list)
  const prove = (label, entry, required) => {
    const evidence = Array.isArray(entry.evidence) ? entry.evidence : []
    if (required && !evidence.length) out.push(label + ': no evidence')
    for (const e of evidence) {
      const problem = evidenceProblem(e, state.head, deps, files)
      if (problem) out.push(label + ': ' + problem)
    }
  }
  const prose = (label, entry, fields) => {
    for (const field of fields) {
      if (typeof entry[field] !== 'string' || !entry[field].trim()) out.push(label + ': ' + field + ' is missing')
      else if (PROSE_REF.test(entry[field])) out.push(label + ': move the file:line in ' + field + ' to evidence, where it is checked')
    }
  }
  const decide = (label, entry) => {
    if (entry.decision !== 'auto' && entry.decision !== 'ask') out.push(label + ': decision must be "auto" or "ask"')
    if (entry.decision !== 'ask') return
    const filled = text => typeof text === 'string' && Boolean(text.trim())
    const options = Array.isArray(entry.options) ? entry.options : []
    if (!filled(entry.question)) out.push(label + ': an "ask" decision needs a question')
    if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS || !options.every(o => filled(o?.label) && filled(o?.effect))) out.push(label + ': an "ask" decision needs ' + MIN_OPTIONS + ' to ' + MAX_OPTIONS + ' options, each with a label and an effect')
  }
  const onTouchedLine = entry => (entry.evidence ?? []).some(e => state.touched?.[e.path]?.includes(e.line))
  const isEarlier = entry => earlier.some(e => e.number === entry.earlier && e.status === 'not fixed')

  if (findings.pr !== state.pr) out.push('pr does not match the PR that history was run for')
  if (findings.head !== state.head) out.push('head does not match the head that history recorded: run history again')
  if (!items.length && !findings.ticketNote) out.push('no ticket items: say why in ticketNote')

  items.forEach((item, i) => {
    const label = 'T' + (i + 1)
    prose(label, item, item.status === 'met' ? ['text'] : ['text', 'detail'])
    if (!ITEM_STATUS.has(item.status)) out.push(label + ': unknown status ' + item.status)
    prove(label, item, item.status === 'met')
    const planned = fixes.some(f => f.tag === 'ticket ' + label)
    const open = item.status === 'not met' || item.status === "can't tell"
    if (open !== planned) out.push(label + ': ' + (open ? 'needs a fix tagged "ticket ' + label + '"' : 'is ' + item.status + ' but has a fix'))
  })

  fixes.forEach((fix, i) => {
    const label = 'fixes[' + i + ']'
    prose(label, fix, ['title', 'why', 'fix'])
    if (!TAG.test(fix.tag ?? '')) out.push(label + ': tag must be "ticket Tn", "bug", "conflict" or "CI"')
    if (/^ticket T/.test(fix.tag ?? '') && !items[Number(fix.tag.slice(8)) - 1]) out.push(label + ': ' + fix.tag + ' is not in items')
    decide(label, fix)
    if (/^ticket T/.test(fix.tag ?? '') && items[Number(fix.tag.slice(8)) - 1]?.status === "can't tell" && fix.decision !== 'ask') out.push(label + ": a can't tell item needs the decision \"ask\"")
    prove(label, fix, fix.tag === 'bug')
    if (fix.tag !== 'bug') return
    prose(label, fix, ['trigger'])
    if (fix.verdict !== 'confirmed') out.push(label + ': a bug needs verdict "confirmed" from the finding verifier')
    if (followUp && !isEarlier(fix) && !onTouchedLine(fix) && !SEVERE.has(fix.severe)) out.push(label + ': not caused by the changes since the last review, so it cannot be raised now')
  })

  shouldFix.forEach((entry, i) => {
    const label = 'shouldFix[' + i + ']'
    prose(label, entry, ['title', 'why', 'fix'])
    if (entry.overlap) return
    decide(label, entry)
    prove(label, entry, true)
    if (entry.verdict !== 'confirmed') out.push(label + ': needs verdict "confirmed" from the finding verifier')
    if (followUp && !isEarlier(entry)) out.push(label + ': a follow-up review raises no new should-fix item')
  })

  if (shouldFix.length > MAX_SHOULD_FIX) out.push('more than ' + MAX_SHOULD_FIX + ' should-fix items')

  if (followUp) {
    if (items.length > state.ticketItems && !findings.ticketChanged) out.push('new ticket items: keep the ' + state.ticketItems + ' of the last review, or say in ticketChanged what the ticket changed since')
    if (!earlier.length && /^\d+\. \*\*/m.test(state.report ?? '')) out.push('earlier is empty: give the status of every item of the last review')
    earlier.forEach(entry => {
      const label = 'earlier ' + entry.number
      prose(label, entry, ['title', 'detail'])
      if (!EARLIER_STATUS.has(entry.status)) out.push(label + ': unknown status ' + entry.status)
      prove(label, entry, false)
      if (entry.status === 'not fixed' && ![...fixes, ...shouldFix].some(f => f.earlier === entry.number)) out.push(label + ': is not fixed but no item carries "earlier": ' + entry.number)
    })
    const numbers = [...(state.report ?? '').matchAll(/^(\d+)\. \*\*/gm)].map(m => Number(m[1]))
    for (const n of numbers) if (!earlier.some(e => e.number === n)) out.push('earlier ' + n + ': no status given')
  }

  return out
}

function record(pr, findings, deps) {
  const state = load(deps, pr, 'history')
  if (!state) return ['run history for PR ' + pr + ' first']

  const found = problems(findings, state, deps)
  if (!found.length) save(deps, pr, 'findings', findings)
  return found
}

function verdict(findings, state) {
  const statuses = (findings.items ?? []).filter(i => i.status !== 'out of scope').map(i => i.status)
  const steps = (state.mode === 'follow-up' ? FOLLOW_UP_STEPS : FIRST_STEPS).map(step => (step === 'ci' && typeof state.pr === 'string' ? 'conflict' : step))
  const missing = steps.filter(step => !(findings.done ?? []).includes(step))
  const job = statuses.includes('not met') ? 'No' : !statuses.length || statuses.includes("can't tell") ? "Can't confirm" : 'Yes'
  const clean = (findings.fixes ?? []).some(f => !f.tag.startsWith('ticket ')) ? 'No' : missing.length || findings.unfinished ? "Can't confirm" : 'Yes'
  const merge = job === 'No' || clean === 'No' ? 'No' : job === 'Yes' && clean === 'Yes' ? 'Yes' : "Can't confirm"
  return { job, clean, merge, missing }
}

function refs(entry) {
  const places = (entry.evidence ?? []).map(e => '`' + e.path + ':' + e.line + '`')
  const docs = (entry.docs ?? []).map(url => '<' + url + '>')
  return places.length || docs.length ? ' (' + [...places, ...docs].join(', ') + ')' : ''
}

const sentence = text => (/[.!?]$/.test(text.trim()) ? text.trim() : text.trim() + '.')
const count = (n, word) => n + ' ' + word + (n === 1 ? '' : word === 'fix' ? 'es' : 's')

function section(findings, state, result, numbering) {
  const out = ['### ' + findings.pr + ': ' + result.merge, '']
  const items = findings.items ?? []
  const earlier = state.mode === 'follow-up' ? findings.earlier ?? [] : []
  const numbered = (entry, tag) => {
    const title = entry.title.trim().replace(/[.]$/, '')
    out.push(numbering.next++ + '. **' + title + (tag ? ' (' + tag + ')' : '') + '.** ' + sentence(entry.why + refs(entry)) + (entry.trigger ? ' Happens when: ' + sentence(entry.trigger) : '') + ' Fix: ' + sentence(entry.fix))
  }

  if (state.mode === 'follow-up') {
    const closed = earlier.filter(e => e.status !== 'not fixed').length
    out.push('**Since the last review — ' + closed + ' of ' + count(earlier.length, 'item') + ' closed**', '')
    if (state.sameHead) out.push('No code was pushed since that review.', '')
    for (const e of earlier) out.push('- Earlier ' + e.number + ' ' + e.status + ' — ' + e.title.trim().replace(/[.]$/, '') + ': ' + e.detail + refs(e))
    if (earlier.length) out.push('')
  }

  if (findings.unfinished || result.missing.length) out.push('Not finished: ' + sentence(findings.unfinished || 'these checks did not run: ' + result.missing.join(', ')), '')

  out.push('**Ticket' + (findings.ticket ? ' ' + findings.ticket : '') + '**', '')
  items.forEach((item, i) => out.push('- T' + (i + 1) + ' ' + item.status + ' — ' + item.text + (item.detail ? ': ' + item.detail : '') + refs(item)))
  if (!items.length) out.push(findings.ticketNote)
  out.push('')

  if (findings.fixes?.length) {
    out.push('**Fix plan — ' + count(findings.fixes.length, 'fix') + '**', '')
    for (const fix of findings.fixes) numbered(fix, fix.tag)
    out.push('')
  }

  if (findings.shouldFix?.length) {
    out.push('**Should fix — ' + count(findings.shouldFix.length, 'item') + ' (do not block the merge)**', '')
    for (const entry of findings.shouldFix) numbered(entry, entry.overlap ? 'overlap' : null)
    out.push('')
  }

  for (const [title, lines] of [['Design remarks:', findings.remarks], ['Process gaps:', findings.gaps]]) {
    if (lines?.length) out.push(title, '', ...lines.map(l => '- ' + l), '')
  }

  return out.join('\n').trimEnd()
}

function report(prs, deps) {
  const numbering = { next: 1 }
  const rows = []
  const sections = []

  for (const pr of prs) {
    const state = load(deps, pr, 'history')
    const findings = load(deps, pr, 'findings')
    if (!state || findings?.head !== state.head) throw new Error('PR ' + pr + ' has no recorded findings for its current head')

    const result = verdict(findings, state)
    const row = '| ' + [pr, findings.ticket || 'none', result.job, result.clean, '**' + result.merge + '**'].join(' | ') + ' |'
    const body = section(findings, state, result, numbering)
    const single = [headerFor(pr), '| --- | --- | --- | --- | --- |', row, '', body].join('\n')

    rows.push(row)
    sections.push(body)
    save(deps, pr, 'last', { at: deps.now(), head: state.head, report: single })
  }

  return [headerFor(prs[0]), '| --- | --- | --- | --- | --- |', ...rows, '', sections.join('\n\n')].join('\n') + '\n'
}

function decisions(prs, deps) {
  const out = []
  let number = 1

  for (const pr of prs) {
    const findings = load(deps, pr, 'findings')
    if (!findings || findings.head !== load(deps, pr, 'history')?.head) throw new Error('PR ' + pr + ' has no recorded findings for its current head')

    for (const entry of [...(findings.fixes ?? []), ...(findings.shouldFix ?? [])]) {
      const { title, fix, question, options } = entry
      out.push({ number: number++, pr: findings.pr, decision: entry.overlap ? 'none' : entry.decision, title, fix, ...(entry.decision === 'ask' && !entry.overlap ? { question, options } : {}) })
    }
  }

  return out
}

function comment(pr, deps) {
  if (!isPr(pr)) throw new Error('a branch has no PR to comment on')
  const last = load(deps, pr, 'last')
  if (!last) throw new Error('PR ' + pr + ' has no report')
  return last.report + '\n\n<!-- co-dev:review-pr head=' + last.head + ' -->\n'
}

function main(argv, deps = defaults()) {
  const [command, ...rest] = argv
  const at = command === 'history' ? rest.indexOf('--pushed') : -1
  const pushed = at < 0 ? null : rest.splice(at, 2)[1] ?? ''
  const prs = rest.filter(a => a !== '--fresh')

  if ((pushed !== null && !SHA.test(pushed)) || !prs.length || !(prs.every(isPr) || (prs.every(isBranch) && pushed === null)) || (rest.includes('--fresh') && command !== 'history')) throw new Error('usage: review-state.js history <PR|branch> [--fresh] | history <PR> --pushed <commit> | record <PR|branch> < findings.json | report <PR|branch>... | decisions <PR|branch>... | comment <PR>; PRs and branches are never mixed')
  if (command === 'history') return JSON.stringify(history(prs[0], { fresh: rest.includes('--fresh'), pushed }, deps), null, 2) + '\n'
  if (command === 'report') return report(prs, deps)
  if (command === 'decisions') return JSON.stringify(decisions(prs, deps), null, 2) + '\n'
  if (command === 'comment') return comment(prs[0], deps)
  if (command !== 'record') throw new Error('unknown command ' + command)

  const found = record(prs[0], JSON.parse(fs.readFileSync(0, 'utf8')), deps)
  if (found.length) throw new Error('not recorded:\n- ' + found.join('\n- '))
  return 'recorded\n'
}

if (require.main === module) {
  try {
    process.stdout.write(main(process.argv.slice(2)))
  } catch (error) {
    process.stderr.write(error.message + '\n')
    process.exitCode = 1
  }
}

module.exports = { history, record, report, decisions, comment, verdict, main }
