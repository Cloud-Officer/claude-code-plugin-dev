#!/usr/bin/env node
'use strict'

const { openerAt, bodiesEnd } = require('./lib/heredoc.js')
const { runHook, deny } = require('./lib/hook-io.js')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ALLOWED_PARENTS = ['.claude/worktrees', '.worktrees']
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])
const ADD_OPTS_WITH_VALUE = new Set(['-b', '-B', '--reason'])
const ROOT_COMMAND = /^git rev-parse --show-toplevel(?:\s+2>\s*\/dev\/null)?$/
const REDIRECT = /&>>?|<<<|<<-?|<>|>>|>\||[<>]&|[<>](?!\()/y
const FOLDER_COMMANDS = new Set(['cd', 'pushd', 'popd'])
const UNKNOWN_SEGMENT = '\uFFFD'
const KEYWORDS = new Set(['{', 'do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', 'time'])
const NAME_COMMANDS = new Set(['for', 'select', 'read', 'mapfile', 'readarray', 'getopts', 'unset', 'export', 'declare', 'typeset', 'local', 'readonly', 'let'])

function expansionEnd(src, start, close) {
  let quoted = false
  const heredocs = []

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
    } else if (close === ')' && !quoted && c === '#' && /[\s;&|(]/.test(src[i - 1])) {
      const eol = src.indexOf('\n', i)
      if (eol === -1) return -1
      i = eol - 1
    } else if (close === ')' && !quoted && c === '<' && src[i + 1] === '<') {
      const opener = openerAt(src, i)
      if (opener) heredocs.push(opener)
      i += (opener?.length ?? 3) - 1
    } else if (c === '\n' && !quoted && heredocs.length) {
      i = bodiesEnd(src, i, heredocs)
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
  let isRedirectTarget = false
  const heredocs = []

  const add = (text, quoted) => {
    word = word ?? []
    const last = word[word.length - 1]
    if (last?.text !== undefined && last.quoted === quoted) last.text += text
    else word.push({ text, quoted })
  }
  const push = () => {
    if (word && !isRedirectTarget) words.push(word)
    if (word) isRedirectTarget = false
    word = null
  }
  const end = op => {
    push()
    isRedirectTarget = false
    if (words.length) statements.push({ words, scope, before, after: op, index: statements.length })
    if (words.length || op !== '\n') before = op
    words = []
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    const next = command[i + 1]
    const expansion = quote !== "'" && (c === '$' || c === '`') ? readExpansion(command, i) : null
    REDIRECT.lastIndex = i
    const redirect = quote ? null : REDIRECT.exec(command)

    if (expansion) {
      if (expansion.body !== undefined) parse(expansion.body, scope, statements)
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
    } else if (redirect) {
      if (/^\d+$/.test(textOf(word ?? []))) word = null
      push()
      const opener = openerAt(command, i)
      if (opener) heredocs.push(opener)
      isRedirectTarget = !opener
      i += (opener?.length ?? redirect[0].length) - 1
    } else if (c === '#' && !word) {
      const eol = command.indexOf('\n', i)
      i = (eol === -1 ? command.length : eol) - 1
    } else if ((c === '&' || c === '|') && next === c) {
      end(c + c)
      i++
    } else if (c === ';' || c === '&' || c === '|' || c === '\n') {
      end(c)
      if (c === '\n') i = bodiesEnd(command, i, heredocs)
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

    const reliable = before !== '||' && before !== '|' && after !== '|' && after !== '&'
    const isExport = i < words.length && textOf(words[i]) === 'export'
    if (isExport) found.push(...words.slice(i + 1).map(readAssignment).filter(Boolean))

    if (i === words.length || isExport) {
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
    if (ROOT_COMMAND.test(part.body?.trim() ?? '')) {
      value = [{ text: root() }]
    } else if (part.name) {
      const all = assigned.get(part.name) ?? []
      const only = all.length === 1 ? all[0] : null
      if (only && only.statement.index < statement.index && isVisible(only.statement, statement)) {
        value = expandHome(expand(only.value, only.statement, assigned, root))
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
  const folderChanges = statements.filter(s => FOLDER_COMMANDS.has(textOf(s.words.find(w => !KEYWORDS.has(textOf(w))) ?? [])))

  for (const statement of statements) {
    const words = statement.words.map(w => expand(w, statement, assigned, root))
    const tokens = words.map(textOf)
    const changesFolder = folderChanges.some(s => s.index < statement.index && isVisible(s, statement))
    const gitAt = tokens.findIndex(t => t === 'git' || t.endsWith('/git'))
    if (gitAt === -1) continue

    let i = gitAt + 1
    let gitDir = null

    while (i < tokens.length && tokens[i].startsWith('-')) {
      const opt = tokens[i]
      if (opt === '-C') gitDir = words[i + 1]
      i += GIT_OPTS_WITH_VALUE.has(opt) ? 2 : 1
    }

    if (tokens[i] !== 'worktree' || tokens[i + 1] !== 'add') continue

    for (let j = i + 2; j < tokens.length; j++) {
      const t = tokens[j]

      if (t === '--') {
        if (words[j + 1] !== undefined) targets.push({ target: words[j + 1], gitDir, changesFolder })
        break
      }

      if (ADD_OPTS_WITH_VALUE.has(t)) {
        j++
      } else if (!t.startsWith('-')) {
        targets.push({ target: words[j], gitDir, changesFolder })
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

function repoRoots(dir) {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 })
    const [top, common] = out.trim().split('\n')
    return { top, main: path.basename(common) === '.git' ? path.dirname(common) : top }
  } catch {
    return { top: dir, main: dir }
  }
}

function expandHome(parts) {
  const at = parts.findIndex(p => p.quoted || p.text !== '')
  const first = parts[at]
  if (first?.text === undefined || first.quoted || !/^~(?:\/|$)/.test(textOf(parts))) return parts
  return [{ text: os.homedir() + first.text.slice(1) }, ...parts.slice(at + 1)]
}

function physicalPath(file) {
  let at = path.parse(file).root
  for (const segment of file.split(path.sep)) {
    if (segment === '..') at = path.dirname(at)
    else if (segment && segment !== '.') at = realpath(path.join(at, segment))
  }
  return at
}

function isAllowed({ target, base, roots }) {
  const isRelative = base === null && !path.isAbsolute(textOf(target))
  const from = isRelative ? path.sep : base ?? path.sep
  const parents = (isRelative ? [path.sep] : [roots.top, roots.main])
    .flatMap(root => ALLOWED_PARENTS.map(p => path.join(physicalPath(root), p)))
    .flatMap(parent => [parent, physicalPath(parent)])
  const isBelow = (file, parent) => file.startsWith(parent + path.sep)
  const locate = text => physicalPath(path.isAbsolute(text) ? text : from + path.sep + text)

  const unknownAt = target.findIndex(p => p.text === undefined)
  if (unknownAt !== -1) {
    const known = textOf(target.slice(0, unknownAt))
    const folder = known.slice(0, known.lastIndexOf('/') + 1)
    if (!folder || !parents.some(p => locate(folder) === p || isBelow(locate(folder), p))) return false
  }

  const full = target.map(p => p.text ?? UNKNOWN_SEGMENT).join('')
  if (isRelative && /^\.\.(?:\/|$)/.test(path.normalize(full))) return false

  const file = locate(full)
  return parents.some(p => isBelow(file, p))
}

// The folder git runs in, or null when the command changes it in a way that is not followed.
function baseFolder(gitDir, changesFolder, cwd) {
  const dir = expandHome(gitDir ?? [])
  const text = textOf(dir)
  if (dir.some(p => p.text === undefined) || (changesFolder && !path.isAbsolute(text))) return null
  return realpath(path.resolve(cwd, text))
}

// With an unknown base folder, an absolute target names its own repository.
function repoOfTarget(target) {
  const root = /^(\/.*?)\/(?:\.claude\/worktrees|\.worktrees)\//.exec(textOf(target))?.[1]
  return root && fs.existsSync(path.join(root, '.git')) ? { top: root, main: root } : null
}

function decide(input) {
  if (input?.tool_name !== 'Bash') return null

  const cwd = input.cwd || '/'
  const rootsOf = dir => (input.repoRoot ? { top: input.repoRoot, main: input.repoRoot } : repoRoots(dir))
  const bad = worktreeAddTargets(String(input.tool_input?.command ?? ''), () => rootsOf(cwd).top)
    .map(({ target: written, gitDir, changesFolder }) => {
      const target = expandHome(written)
      const base = baseFolder(gitDir, changesFolder, cwd)
      return { target, base, roots: (base === null && repoOfTarget(target)) || rootsOf(base ?? cwd) }
    })
    .filter(item => !isAllowed(item))
  if (!bad.length) return null

  const prefix = bad.some(b => b.base === null) ? '' : bad[0].roots.main + '/'
  const where = prefix ? 'with the path written out' : 'from the root of the repository'
  return deny('git worktree add outside the repository is blocked (' + bad.map(b => textOf(b.target)).join(', ') + '): it leaves folders next to the repo that nothing cleans up. Create the worktree inside the repo instead, ' + where + ': "' + prefix + '.claude/worktrees/<branch>" (or "' + prefix + '.worktrees/<branch>" if the repo already uses that), where <branch> is the branch name with each / replaced by -. Or use the co-dev:work-issue skill, which manages worktrees for you.')
}

if (require.main === module) {
  runHook(decide)
}

module.exports = { decide }
