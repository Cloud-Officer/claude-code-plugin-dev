#!/usr/bin/env node
'use strict'

const { runHook, deny } = require('./lib/hook-io.js')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ALLOWED_PARENTS = ['.claude/worktrees', '.worktrees']
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])
const ADD_OPTS_WITH_VALUE = new Set(['-b', '-B', '--reason'])
const ROOT_COMMAND = 'git rev-parse --show-toplevel'
const UNKNOWN_SEGMENT = '\uFFFD'
const KEYWORDS = new Set(['{', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time'])
const NAME_COMMANDS = new Set(['for', 'select', 'read', 'mapfile', 'readarray', 'getopts', 'unset', 'export', 'declare', 'typeset', 'local', 'readonly', 'let'])

function expansionEnd(src, start, close) {
  let quoted = false

  for (let i = start; i < src.length; i++) {
    const c = src[i]

    if (c === '\\') {
      i++
    } else if (c === close && !quoted) {
      return i
    } else if (close === '`') {
      continue
    } else if (c === '"') {
      quoted = !quoted
    } else {
      if (c === "'" && !quoted) i = src.indexOf("'", i + 1)
      else if (c === '`') i = expansionEnd(src, i + 1, '`')
      else if (c === '$' && src[i + 1] === '(') i = expansionEnd(src, i + 2, ')')
      else if (c === '$' && src[i + 1] === '{') i = expansionEnd(src, i + 2, '}')
      else if (c === '(' && close === ')' && !quoted) i = expansionEnd(src, i + 1, ')')
      if (i === -1) return -1
    }
  }

  return -1
}

function readExpansion(src, i) {
  const open = ['`', '$(', '${'].find(o => src.startsWith(o, i))

  if (open) {
    const start = i + open.length
    const end = expansionEnd(src, start, { '`': '`', '$(': ')', '${': '}' }[open])
    if (end === -1) return null
    const inner = src.slice(start, end)
    const raw = src.slice(i, end + 1)
    if (open !== '${') return { raw, body: inner }
    return { raw, name: /^[A-Za-z_]\w*$/.test(inner) ? inner : null }
  }

  const re = /\$(?:([A-Za-z_]\w*)|[\d@*#?$!-])/y
  re.lastIndex = i
  const m = re.exec(src)
  return m && { raw: m[0], name: m[1] ?? null }
}

// A word is a list of parts: { text, quoted } when literal, { raw, quoted, name or body } for an expansion.
function parse(command, outer = null, statements = []) {
  let scope = { outer }
  let words = []
  let word = null
  let quote = null
  let before = null

  const add = (text, quoted) => {
    word = word ?? []
    const last = word[word.length - 1]
    if (last?.text !== undefined && last.quoted === quoted) last.text += text
    else word.push({ text, quoted })
  }
  const push = () => {
    if (word) words.push(word)
    word = null
  }
  const end = op => {
    push()
    if (words.length) statements.push({ words, scope, before, after: op, index: statements.length })
    if (words.length || op !== '\n') before = op
    words = []
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    const next = command[i + 1]
    const expansion = quote !== "'" && (c === '$' || c === '`') ? readExpansion(command, i) : null

    if (expansion) {
      if (expansion.body !== undefined && !quote) parse(expansion.body, scope, statements)
      word = word ?? []
      word.push({ ...expansion, quoted: quote !== null })
      i += expansion.raw.length - 1
    } else if (c === '\\' && quote !== "'" && next !== undefined) {
      if (next !== '\n') add(next, true)
      i++
    } else if (quote) {
      if (c === quote) quote = null
      else add(c, true)
    } else if (c === '"' || c === "'") {
      quote = c
      add('', true)
    } else if ((c === '&' || c === '|') && next === c) {
      end(c + c)
      i++
    } else if (c === ';' || c === '&' || c === '|' || c === '\n') {
      end(c)
    } else if (c === '(') {
      end(c)
      scope = { outer: scope }
    } else if (c === ')') {
      end(c)
      scope = scope.outer ?? scope
    } else if (c === ' ' || c === '\t') {
      push()
    } else {
      add(c, false)
    }
  }

  end(null)
  return statements
}

function textOf(parts) {
  return parts.map(p => p.text ?? p.raw).join('')
}

function readAssignment([first, ...rest]) {
  const m = first.text !== undefined && !first.quoted ? /^([A-Za-z_]\w*)(\+?)=/.exec(first.text) : null
  return m && { name: m[1], append: m[2] === '+', value: [{ text: first.text.slice(m[0].length) }, ...rest] }
}

// Maps each name to its assignments; null stands for one whose value or effect cannot be known.
function collectAssignments(statements) {
  const assigned = new Map()
  const record = (name, entry) => assigned.set(name, [...(assigned.get(name) ?? []), entry])

  for (const statement of statements) {
    const { words, before, after } = statement
    let i = 0
    while (i < words.length && KEYWORDS.has(textOf(words[i]))) i++

    const found = []
    for (let a; i < words.length && (a = readAssignment(words[i])); i++) found.push(a)

    if (i === words.length) {
      const reliable = before !== '||' && before !== '|' && after !== '|' && after !== '&'
      for (const { name, append, value } of found) record(name, reliable && !append ? { statement, value } : null)
    } else if (NAME_COMMANDS.has(textOf(words[i]))) {
      for (const word of words.slice(i + 1)) {
        const name = /^([A-Za-z_]\w*)(?:\+?=|$)/.exec(textOf(word))?.[1]
        if (name) record(name, null)
      }
    }
  }

  return assigned
}

function isVisible(from, to) {
  for (let scope = to.scope; scope; scope = scope.outer) {
    if (scope === from.scope) return true
  }
  return false
}

function expand(word, statement, assigned, root) {
  return word.flatMap(part => {
    if (part.text !== undefined) return [part]

    let value = null
    if (part.body?.trim() === ROOT_COMMAND) {
      value = [{ text: root() }]
    } else if (part.name) {
      const all = assigned.get(part.name) ?? []
      const only = all.length === 1 ? all[0] : null
      if (only && only.statement.index < statement.index && isVisible(only.statement, statement)) {
        value = expand(only.value, only.statement, assigned, root)
      }
    }

    const shiftsWords = value && !part.quoted && (textOf(value) === '' || value.some(p => /[\s*?[]/.test(p.text ?? '')))
    return value && !shiftsWords ? value : [{ raw: part.raw }]
  })
}

function worktreeAddTargets(command, root) {
  const targets = []
  const statements = parse(command)
  const assigned = collectAssignments(statements)

  for (const statement of statements) {
    const words = statement.words.map(w => expand(w, statement, assigned, root))
    const tokens = words.map(textOf)
    const gitAt = tokens.findIndex(t => t === 'git' || t.endsWith('/git'))
    if (gitAt === -1) continue

    let i = gitAt + 1
    let gitDir = null

    while (i < tokens.length && tokens[i].startsWith('-')) {
      const opt = tokens[i]
      if (opt === '-C') gitDir = words[i + 1]?.every(p => p.text !== undefined) ? tokens[i + 1] : null
      i += GIT_OPTS_WITH_VALUE.has(opt) ? 2 : 1
    }

    if (tokens[i] !== 'worktree' || tokens[i + 1] !== 'add') continue

    for (let j = i + 2; j < tokens.length; j++) {
      const t = tokens[j]

      if (t === '--') {
        if (words[j + 1] !== undefined) targets.push({ target: words[j + 1], gitDir })
        break
      }

      if (ADD_OPTS_WITH_VALUE.has(t)) {
        j++
      } else if (!t.startsWith('-')) {
        targets.push({ target: words[j], gitDir })
        break
      }
    }
  }

  return targets
}

function realpath(dir) {
  try {
    return fs.realpathSync(dir)
  } catch {
    return dir
  }
}

function repoRoot(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || dir
  } catch {
    return dir
  }
}

function physicalPath(file) {
  let at = path.parse(file).root
  for (const segment of file.split(path.sep)) {
    if (segment === '..') at = path.dirname(at)
    else if (segment && segment !== '.') at = realpath(path.join(at, segment))
  }
  return at
}

function isAllowed(target, base, top) {
  const parents = ALLOWED_PARENTS.map(p => path.join(physicalPath(top), p))
  const isBelow = (file, parent) => file.startsWith(parent + path.sep)
  const locate = text => {
    const file = text === '~' || text.startsWith('~/') ? os.homedir() + text.slice(1) : text
    return physicalPath(path.isAbsolute(file) ? file : base + path.sep + file)
  }

  const unknownAt = target.findIndex(p => p.text === undefined)
  if (unknownAt !== -1) {
    const known = textOf(target.slice(0, unknownAt))
    const folder = known.slice(0, known.lastIndexOf('/') + 1)
    if (!folder || !parents.some(p => locate(folder) === p || isBelow(locate(folder), p))) return false
  }

  const file = locate(target.map(p => p.text ?? UNKNOWN_SEGMENT).join(''))
  return parents.some(p => isBelow(file, p))
}

function decide(input) {
  if (input?.tool_name !== 'Bash') return null

  const cwd = input.cwd || '/'
  const rootOf = dir => input.repoRoot ?? repoRoot(dir)
  const bad = worktreeAddTargets(String(input.tool_input?.command ?? ''), () => rootOf(cwd))
    .map(({ target, gitDir }) => {
      const base = realpath(gitDir ? path.resolve(cwd, gitDir) : cwd)
      return { target, base, top: rootOf(base) }
    })
    .filter(({ target, base, top }) => !isAllowed(target, base, top))
  if (!bad.length) return null

  const { top } = bad[0]
  return deny('git worktree add outside the repository is blocked (' + bad.map(b => textOf(b.target)).join(', ') + '): it leaves folders next to the repo that nothing cleans up. Create the worktree inside the repo instead, with the path written out: "' + top + '/.claude/worktrees/<branch>" (or "' + top + '/.worktrees/<branch>" if the repo already uses that), where <branch> is the branch name with each / replaced by -. Or use the co-dev:work-issue skill, which manages worktrees for you.')
}

if (require.main === module) {
  runHook(decide)
}

module.exports = { decide }
