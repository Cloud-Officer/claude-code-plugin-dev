#!/usr/bin/env node
'use strict'

const { runHook, deny } = require('./lib/hook-io.js')

const VERIFIER = /(?:^|:)resolved-issue-verifier$/
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'StructuredOutput'])
const MCP_READ_OP = /^(?:get|list|search|fetch)(?:[A-Z_]|$)|^(?:issue|pull_request)_read$/
const SAFE_REDIRECT = /(?:^|\s)(?:\d?>&\d|&?\d?>\s*\/dev\/null)(?=\s|$|[;|&])/g
const COMMAND_WORD = /^[a-z][\w.-]*$/

const GIT_READ = new Set(['log', 'show', 'diff', 'blame', 'grep', 'status', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'shortlog', 'merge-base', 'name-rev'])
const GH_READ = {
  pr: new Set(['view', 'diff', 'list', 'checks', 'status']),
  issue: new Set(['view', 'list', 'status']),
  repo: new Set(['view']),
  release: new Set(['view', 'list']),
  run: new Set(['view', 'list']),
}
const JIRA_READ = { issue: new Set(['view', 'list']), sprint: new Set(['list']), epic: new Set(['list']) }

const PLAIN = new Set(['cat', 'head', 'tail', 'wc', 'ls', 'grep', 'egrep', 'fgrep', 'jq', 'cut', 'tr', 'diff', 'basename', 'dirname', 'pwd', 'echo', 'printf', 'which', 'file', 'stat', 'nl', 'comm', 'cd', 'true'])

function abbreviates(arg, flag) {
  const name = arg.split('=')[0]
  return flag.startsWith('--') && name.startsWith('--') && name.length > 2 && flag.startsWith(name)
}

function hasFlag(args, flags) {
  return args.some(a => flags.some(f => a === f || a.startsWith(f + '=') || abbreviates(a, f) || (f.length === 2 && /^-[^-]/.test(a) && a.slice(1).includes(f[1]))))
}

const CHECKS = {
  git(args) {
    if (!GIT_READ.has(args[0])) return '`git ' + (args[0] ?? '') + '` is not a read-only git subcommand'
    if (hasFlag(args, ['--output', '--open-files-in-pager', '--ext-diff', '-O'])) return '`git ' + args[0] + '` with an option that writes a file or runs a program'
    return null
  },
  gh(args) {
    if (args[0] === 'search') return null
    if (args[0] === 'api') {
      if (hasFlag(args, ['-f', '-F', '--field', '--raw-field', '--input'])) return '`gh api` with fields or input sends a write request'
      const i = args.findIndex(a => a === '-X' || a === '--method' || a.startsWith('--method=') || /^-X./.test(a))
      if (i >= 0) {
        const method = args[i].includes('=') ? args[i].split('=')[1] : /^-X./.test(args[i]) ? args[i].slice(2) : args[i + 1]
        if (String(method).toUpperCase() !== 'GET') return '`gh api` must stay a GET request'
      }
      return null
    }
    if (GH_READ[args[0]]?.has(args[1])) return null
    return '`gh ' + args.slice(0, 2).join(' ') + '` is not a read-only gh command'
  },
  jira(args) {
    return JIRA_READ[args[0]]?.has(args[1]) ? null : '`jira ' + args.slice(0, 2).join(' ') + '` is not a read-only jira command'
  },
  find(args) {
    return hasFlag(args, ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls']) ? '`find` with an action that runs a program or writes' : null
  },
  rg(args) {
    return hasFlag(args, ['--pre']) ? '`rg --pre` runs a program' : null
  },
  sort(args) {
    return hasFlag(args, ['-o', '--output', '--compress-program']) ? '`sort` with an option that writes a file or runs a program' : null
  },
  uniq(args) {
    return args.filter(a => !a.startsWith('-')).length > 1 ? '`uniq` with an output file' : null
  },
}

function split(command) {
  const segments = []
  let current = []
  let word = null
  let quote = null

  const endWord = () => {
    if (word !== null) current.push(word)
    word = null
  }
  const endSegment = () => {
    endWord()
    if (current.length) segments.push(current)
    current = []
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]

    if (quote === "'") {
      if (c === "'") quote = null
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '$' || c === '`') return null
      else if (c === '\\' && i + 1 < command.length) word += command[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      word = word ?? ''
    } else if (c === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[++i]
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      endSegment()
    } else if (c === ' ' || c === '\t') {
      endWord()
    } else if ('$`<>(){}'.includes(c)) {
      return null
    } else {
      word = (word ?? '') + c
    }
  }

  if (quote) return null
  endSegment()
  return segments
}

function bashProblem(command) {
  const segments = split(String(command ?? '').replace(SAFE_REDIRECT, ' '))
  if (!segments) return 'it uses a redirect, `$(…)`, backticks, `$VAR`, a subshell or an unclosed quote'
  if (!segments.length) return 'it is empty'

  for (const [name, ...args] of segments) {
    if (!COMMAND_WORD.test(name)) return '`' + name + '` is not a plain command name'
    if (CHECKS[name]) {
      const problem = CHECKS[name](args)
      if (problem) return problem
    } else if (!PLAIN.has(name)) {
      return '`' + name + '` is not on the read-only list'
    }
  }

  return null
}

function decide(input) {
  if (!VERIFIER.test(String(input?.agent_type ?? ''))) return null

  const tool = String(input.tool_name ?? '')
  if (READ_TOOLS.has(tool)) return null

  if (tool === 'Bash') {
    const problem = bashProblem(input.tool_input?.command)
    return problem ? deny('The resolved-issue verifier is read-only and this command is blocked: ' + problem + '. Use Read, Grep or Glob, or a plain read command such as git log, git show, gh pr view or gh issue view.') : null
  }

  if (tool.startsWith('mcp__') && MCP_READ_OP.test(tool.split('__').pop())) return null

  return deny('The resolved-issue verifier is read-only: ' + tool + ' is blocked. Draft the comment and planned action in your result; the skill performs every write after its confirmation gate.')
}

if (require.main === module) {
  runHook(decide)
}

module.exports = { decide, bashProblem }
