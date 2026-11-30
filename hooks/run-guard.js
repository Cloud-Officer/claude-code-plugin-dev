#!/usr/bin/env node
'use strict'

const path = require('node:path')
const fs = require('node:fs')

const DEFAULT_LIMIT = 300
const BUILD_LIMIT = 900
const MAX_DEPTH = 5
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'command', 'exec', 'nohup', 'caffeinate', 'env', 'nice', 'stdbuf'])
const SHELLS = new Set(['bash', 'sh', 'zsh'])
const SCRIPT_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const DIRECT_TEST = new Set(['rspec', 'phpunit', 'paratest', 'pest', 'pytest', 'jest', 'vitest', 'behat', 'ctest', 'tox', 'nox'])
const DIRECT_LINT = new Set(['rubocop', 'eslint', 'swiftlint', 'golangci-lint', 'ruff', 'semgrep', 'trivy', 'brakeman', 'phpstan', 'phpcs', 'mypy', 'pyright', 'pylint', 'flake8', 'ktlint', 'detekt'])
const CARGO = new Set(['test', 'build', 'check', 'clippy', 'nextest', 'llvm-cov', 'bench'])
const MAVEN = new Set(['test', 'compile', 'package', 'verify', 'install'])
const PACKAGE_SCRIPT = /^(?:test|t|build|lint|typecheck|check)$|^(?:test|build|lint|check)[:_-]/
const PROJECT_SCRIPT = /^(?:run[-_]?)?(?:tests?|specs?|ci)(?:\.(?:sh|bash|rb|py))?$/
const DOCKER_VALUE_FLAG = /^(?:-[euwvfpl]|--(?:env|user|workdir|volume|file|project-name|name|entrypoint|index|network|env-file|profile|label|publish|mount|platform))$/
const XARGS_VALUE_FLAG = /^-[nPILsdE]$/
const XCODE_ACTIONS = new Set(['test', 'build', 'build-for-testing', 'test-without-building', 'analyze'])
const GRADLE_INFO = new Set(['--stop', '--status', '--version', '-v', '--help', '-h', 'tasks', 'projects', 'dependencies', 'properties', 'help'])
const INFO_FLAGS = new Set(['--version', '--help', '-V', '-h'])
const FILTER_FLAG = /^(?:--filter|--tests|--only|--grep|--testNamePattern|--test-name-pattern|-only-testing|-t|-k|-run|-e|-n|-R)(?:$|[=:])/
const TARGET = /(?:\.[A-Za-z]{1,6}(?::\d+)?$)|::|:\d+$/

function stripHeredocs(command) {
  const out = []
  const pending = []
  let quote = null

  for (const line of command.split('\n')) {
    if (pending.length) {
      const { word, strip } = pending[0]
      if ((strip ? line.replace(/^\t+/, '') : line) === word) pending.shift()
      continue
    }

    out.push(line)

    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (quote) {
        if (c === '\\' && quote === '"') i++
        else if (c === quote) quote = null
      } else if (c === '\\') {
        i++
      } else if (c === "'" || c === '"') {
        quote = c
      } else if (c === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
        const m = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([\w.-]+))/.exec(line.slice(i))
        if (m) {
          pending.push({ strip: m[1] === '-', word: m[2] ?? m[3] ?? m[4] })
          i += m[0].length - 1
        }
      } else if (c === '<' && line.startsWith('<<<', i)) {
        i += 2
      }
    }
  }

  return out.join('\n')
}

function lex(command) {
  const src = stripHeredocs(command)
  const items = []
  let word = null
  let quote = null

  const push = () => {
    if (word !== null) items.push({ word })
    word = null
  }
  const op = value => {
    push()
    items.push({ op: value })
  }

  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const next = src[i + 1]

    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && next !== undefined) word += src[++i]
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      word = word ?? ''
    } else if (c === '\\' && next !== undefined) {
      if (next !== '\n') word = (word ?? '') + next
      i++
    } else if (c === '#' && word === null) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i++
    } else if (c === '>' || c === '<') {
      if (word !== null && /^\d+$/.test(word)) word = null
      push()
      while (src[i + 1] === '>' || src[i + 1] === '<' || src[i + 1] === '&' || src[i + 1] === '|') i++
      items.push({ redirect: true })
    } else if (c === '&' && next === '>') {
      push()
      while (src[i + 1] === '>') i++
      items.push({ redirect: true })
    } else if (c === '|') {
      if (next === '|') {
        i++
        op('||')
      } else {
        if (next === '&') i++
        op('|')
      }
    } else if (c === '&') {
      if (next === '&') i++
      op(';')
    } else if (c === ';' || c === '\n') {
      op(';')
    } else if (c === '(' || c === ')') {
      op(c)
    } else if (c === ' ' || c === '\t') {
      push()
    } else {
      word = (word ?? '') + c
    }
  }

  if (quote) return null
  push()
  return items
}

function parse(command) {
  const items = lex(command)
  if (!items) return []
  let at = 0

  function list(closer) {
    const pipelines = []
    let pipeline = []
    let stage = { tokens: [], groups: [] }

    const endStage = () => {
      if (stage.tokens.length || stage.groups.length) pipeline.push(stage)
      stage = { tokens: [], groups: [] }
    }
    const endPipeline = () => {
      endStage()
      if (pipeline.length) pipelines.push(pipeline)
      pipeline = []
    }

    while (at < items.length) {
      const item = items[at++]

      if (item.redirect) {
        if (items[at]?.word !== undefined) at++
      } else if (item.op === closer || (closer === '}' && item.word === '}' && !stage.tokens.length)) {
        break
      } else if (item.op === '(') {
        stage.groups.push(list(')'))
      } else if (item.word === '{' && !stage.tokens.length) {
        stage.groups.push(list('}'))
      } else if (item.op === '|') {
        endStage()
      } else if (item.op) {
        endPipeline()
      } else {
        stage.tokens.push(item.word)
      }
    }

    endPipeline()
    return pipelines
  }

  return list(null)
}

function seconds(text) {
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(text ?? '')
  return m ? Number(m[1]) * { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : null
}

function readTimeout(tokens) {
  let kill = false
  let i = 1

  while (i < tokens.length && tokens[i].startsWith('-')) {
    const t = tokens[i]
    if (t === '-k' || t === '--kill-after') {
      kill = true
      i += 2
    } else if (/^-k.+|^--kill-after=/.test(t)) {
      kill = true
      i++
    } else if (t === '-s' || t === '--signal') {
      kill = kill || /^(?:SIG)?KILL$|^9$/i.test(tokens[i + 1] ?? '')
      i += 2
    } else {
      kill = kill || /^(?:-s|--signal=)(?:(?:SIG)?KILL|9)$/i.test(t)
      i++
    }
  }

  return { timeout: { kill, secs: seconds(tokens[i]) }, rest: tokens.slice(i + 1) }
}

function skipFlags(tokens, valueFlag) {
  let rest = tokens
  while (rest[0]?.startsWith('-')) rest = rest.slice(valueFlag.test(rest[0]) ? 2 : 1)
  return rest
}

function dockerInner(tokens) {
  let rest = skipFlags(tokens.slice(1), DOCKER_VALUE_FLAG)
  if (rest[0] === 'compose') rest = skipFlags(rest.slice(1), DOCKER_VALUE_FLAG)
  if (rest[0] !== 'exec' && rest[0] !== 'run') return null
  return skipFlags(rest.slice(1), DOCKER_VALUE_FLAG).slice(1)
}

function unwrap(tokens, inherited) {
  let rest = tokens.slice()
  let timeout = inherited

  for (;;) {
    const name = path.basename(rest[0] ?? '')
    if (/^[A-Za-z_]\w*=/.test(rest[0] ?? '')) {
      rest = rest.slice(1)
    } else if (name === 'timeout' || name === 'gtimeout') {
      const parsed = readTimeout(rest)
      timeout = parsed.timeout
      rest = parsed.rest
    } else if (KEYWORDS.has(name)) {
      rest = rest.slice(1)
      while (rest[0]?.startsWith('-')) rest = rest.slice(/^-(?:n|u)$/.test(rest[0]) ? 2 : 1)
    } else if ((name === 'bundle' || name === 'pnpm') && rest[1] === 'exec') {
      rest = rest.slice(2)
    } else if (name === 'npx' || name === 'bunx' || ((name === 'poetry' || name === 'uv') && rest[1] === 'run')) {
      rest = rest.slice(name === 'npx' || name === 'bunx' ? 1 : 2)
      while (rest[0]?.startsWith('-')) rest = rest.slice(1)
    } else if ((name === 'docker' || name === 'docker-compose' || name === 'podman') && dockerInner(rest)?.length) {
      rest = dockerInner(rest)
    } else if (name === 'xargs') {
      rest = skipFlags(rest.slice(1), XARGS_VALUE_FLAG)
    } else if ((name === 'rbenv' || name === 'direnv') && rest[1] === 'exec') {
      rest = rest.slice(name === 'rbenv' ? 2 : 3)
    } else if (SHELLS.has(name) && /\//.test(rest[1] ?? '') && !rest[1].startsWith('-')) {
      rest = rest.slice(1)
    } else if (name === 'ruby' || name === 'php') {
      const script = rest.findIndex((t, i) => i > 0 && /(?:^|\/)(?:rails|rake|rspec|artisan|phpunit|paratest|pest)$/.test(t))
      if (script < 1 || rest.slice(1, script).some(t => /\.(?:rb|php)$/.test(t))) return { rest, timeout }
      rest = rest.slice(script)
    } else {
      return { rest, timeout }
    }
  }
}

function classify(tokens) {
  const name = path.basename(tokens[0] ?? '')
  const args = tokens.slice(1)
  const first = args.find(a => !a.startsWith('-') && !a.startsWith('+'))
  const test = { kind: 'test', limit: DEFAULT_LIMIT }
  const build = { kind: 'build', limit: BUILD_LIMIT }

  if (args.some(a => INFO_FLAGS.has(a))) return null
  if (DIRECT_TEST.has(name)) return test
  if (DIRECT_LINT.has(name)) return isTargeted(tokens) || args.some(a => a.startsWith('$')) ? null : { kind: 'lint', limit: DEFAULT_LIMIT }
  if (name === 'linters') return { kind: 'lint', limit: DEFAULT_LIMIT }
  if (name === 'rails' || name === 'artisan') return /^test(?::|$)/.test(first ?? '') ? test : null
  if (name === 'rake') return args.some(a => /^(?:test|spec)(?::|$)/.test(a)) ? test : null
  if (/^python\d?(?:\.\d+)?$/.test(name)) return args[0] === '-m' && /^(?:pytest|unittest|coverage)$/.test(args[1] ?? '') ? test : null
  if (name === 'coverage') return first === 'run' ? test : null
  if (name === 'cargo') return CARGO.has(first) ? build : null
  if (name === 'mvn' || name === 'mvnw') return args.some(a => MAVEN.has(a)) ? build : null
  if (name === 'make' || name === 'gmake') return args.some(a => PACKAGE_SCRIPT.test(a) || a === 'spec') ? build : null
  if (name === 'cmake') return args.includes('--build') ? build : null
  if (name === 'mix') return first === 'test' ? test : null
  if (name === 'tsc') return { kind: 'build', limit: DEFAULT_LIMIT }
  if (name === 'next' || name === 'vite') return first === 'build' ? build : null
  if (name === 'docker' || name === 'podman' || name === 'docker-compose') return args.slice(0, 2).includes('build') ? build : null
  if (/\//.test(tokens[0]) && PROJECT_SCRIPT.test(name)) return { kind: 'test', limit: BUILD_LIMIT }
  if (name === 'node') return args.includes('--test') ? test : null
  if (name === 'go') return first === 'test' ? test : null
  if (name === 'dotnet') return first === 'test' || first === 'build' ? build : null
  if (name === 'playwright') return first === 'test' ? test : null
  if (SCRIPT_RUNNERS.has(name)) {
    const script = first === 'run' ? args[args.indexOf('run') + 1] : first
    if (/^build/.test(script ?? '') && PACKAGE_SCRIPT.test(script)) return build
    return PACKAGE_SCRIPT.test(script ?? '') || (name === 'yarn' && DIRECT_TEST.has(script)) ? test : null
  }
  if (name === 'swift') return first === 'test' || first === 'build' ? build : null
  if (name === 'xcodebuild') return args.some(a => XCODE_ACTIONS.has(a)) ? build : null
  if (name === 'gradle' || name === 'gradlew') return args.length && !args.some(a => GRADLE_INFO.has(a.split(':').pop())) ? build : null
  return null
}

function closesEarly(tokens) {
  const name = path.basename(tokens[0] ?? '')
  const args = tokens.slice(1)
  if (name === 'head') return 'head'
  if (/^(?:e|f|u)?grep$|^rg$/.test(name)) {
    const hit = args.find(a => /^--(?:max-count|quiet|silent)(?:=|$)/.test(a) || /^-[A-Za-z]*[mq]/.test(a))
    return hit ? name + ' ' + hit : null
  }
  if (name === 'sed') {
    const script = args.find((a, i) => !a.startsWith('-') && (i === 0 || args[i - 1] !== '-f'))
    return /(?:^|[;{}\d/$!\s])[qQ]\d*\s*(?:[;}]|$)/.test(script ?? '') ? 'sed q' : null
  }
  if (name === 'awk' || name === 'gawk') return args.some(a => /(?:^|[{;}\s])exit\b/.test(a)) ? 'awk exit' : null
  return null
}

function isTargeted(tokens) {
  return tokens.slice(1).some(a => FILTER_FLAG.test(a) || TARGET.test(a))
}

function collect(pipelines, inherited, downstream, out, depth) {
  for (const pipeline of pipelines) {
    const closers = pipeline.map(stage => closesEarly(unwrap(stage.tokens, null).rest))

    pipeline.forEach((stage, i) => {
      const closer = closers.slice(i + 1).find(Boolean) ?? downstream
      for (const group of stage.groups) collect(group, inherited, closer, out, depth + 1)

      const { rest, timeout } = unwrap(stage.tokens, inherited)
      if (!rest.length || depth > MAX_DEPTH) return

      const script = SHELLS.has(path.basename(rest[0])) ? rest.findIndex(t => /^-[a-z]*c$/.test(t)) : -1
      if (script > 0 && rest[script + 1] !== undefined) {
        collect(parse(rest[script + 1]), timeout, closer, out, depth + 1)
        return
      }

      if (path.basename(rest[0]) === 'git') out.push({ git: true })
      const runner = classify(rest)
      if (runner) out.push({ ...runner, key: rest.join(' '), targeted: isTargeted(rest), timeout, closer })
    })
  }
  return out
}

function runners(command) {
  return collect(parse(String(command ?? '')), null, null, [], 0)
}

function hasTimeoutBinary(env = process.env) {
  return String(env.PATH || '').split(path.delimiter).some(dir => dir && ['timeout', 'gtimeout'].some(bin => fs.existsSync(path.join(dir, bin))))
}

function repeatedSuite(found) {
  const seen = new Set()
  for (const item of found) {
    if (item.git) {
      seen.clear()
    } else if (!item.targeted) {
      if (seen.has(item.key)) return item.key
      seen.add(item.key)
    }
  }
  return null
}

function problems(command, { timeoutAvailable = true, maxSeconds = null } = {}) {
  const found = runners(command)
  const runs = found.filter(item => !item.git)
  const out = []

  for (const run of runs) {
    const limit = maxSeconds ?? run.limit
    if (run.closer) out.push('`' + run.key + '` is piped into `' + run.closer + '`, which closes the pipe before the run ends: a parallel run then hangs forever and the rest of its output is lost')
    if (!timeoutAvailable) continue
    if (!run.timeout) out.push('`' + run.key + '` has no hard time limit: the Bash timeout only moves it to the background and never kills it')
    else if (!run.timeout.kill) out.push('the `timeout` on `' + run.key + '` has no `-k`, so a process that ignores the first signal survives')
    else if (run.timeout.secs === 0) out.push('`timeout 0` on `' + run.key + '` means no limit')
    else if (run.timeout.secs !== null && run.timeout.secs > limit) out.push('the `timeout` on `' + run.key + '` is over the ' + limit + 's maximum')
  }

  const repeated = repeatedSuite(found)
  if (repeated) out.push('`' + repeated + '` runs more than once in this command with nothing changed in between: save the output once and read the file')

  return { problems: [...new Set(out)], limit: runs.length ? maxSeconds ?? Math.max(...runs.map(r => r.limit)) : null }
}

function decide(input, deps = { env: process.env }) {
  if (input?.tool_name !== 'Bash' || String(deps.env.CO_DEV_RUN_GUARD || '').toLowerCase() === 'off') return null

  const configured = Number(deps.env.CO_DEV_RUN_GUARD_MAX)
  const maxSeconds = Number.isFinite(configured) && configured > 0 ? configured : null
  const result = problems(input.tool_input?.command, { timeoutAvailable: deps.timeoutAvailable ?? hasTimeoutBinary(deps.env), maxSeconds })
  if (!result.problems.length) return null

  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Test, lint and build runs must always end and keep their output. ' + result.problems.join('. ') + '. Use this form: LOG=$(mktemp); timeout -k 10 ' + result.limit + ' <command> > "$LOG" 2>&1; echo "rc=$? log=$LOG"; tail -20 "$LOG". Then search the saved log instead of running again. rc=124 or 137 means it hit the limit: say so, find out why, and do not simply rerun it.',
    },
  }
}

if (require.main === module) {
  let raw = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => { raw += chunk })
  process.stdin.on('end', () => {
    let out
    try {
      out = decide(JSON.parse(raw))
    } catch {
      out = null
    }
    if (out) process.stdout.write(JSON.stringify(out))
    process.exit(0)
  })
}

module.exports = { decide, problems, runners, parse, stripHeredocs, hasTimeoutBinary }
