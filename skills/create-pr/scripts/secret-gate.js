#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ENV_ALLOWED = new Set(['.env.example', '.env.sample', '.env.template'])
const KEY_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore']
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)/
const REF = /^[A-Za-z0-9_][A-Za-z0-9._/@^~-]*$/
const TEMPLATE_MARKER = /\$\{|\{\{|<%/

const PATTERNS = [
  { rule: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { rule: 'private-key', regex: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { rule: 'github-token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { rule: 'slack-token', regex: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g },
  { rule: 'stripe-key', regex: /\b[rs]k_live_[A-Za-z0-9]{16,}\b/g },
]
const QUOTED_ASSIGNMENT = /[A-Za-z0-9_.-]*(?:password|passwd|secret)[A-Za-z0-9_-]*['"]?\s*[:=]\s*(['"])([^'"\s]{4,})\1/gi
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET)[A-Z0-9_]*=([^\s'"$#]\S{3,})\s*$/

function fail(message) {
  const error = new Error(message)
  error.userFacing = true
  throw error
}

function redact(value) {
  const text = String(value)
  return text.length < 12 ? '...' : text.slice(0, 4) + '...' + text.slice(-4)
}

function sensitiveName(file) {
  const normalized = String(file).replace(/\\/g, '/')
  const base = path.posix.basename(normalized).toLowerCase()
  if (base === '.envrc') return null
  if (normalized === '.claude/settings.local.json' || normalized.endsWith('/.claude/settings.local.json')) return 'claude-local-settings'
  if (base === '.env' || (base.startsWith('.env.') && !ENV_ALLOWED.has(base))) return 'env-file'
  if (KEY_EXTENSIONS.some(ext => base.endsWith(ext))) return 'key-file'
  if (SSH_KEY.test(base) && !base.endsWith('.pub')) return 'ssh-private-key'
  if (base.includes('.tfstate')) return 'terraform-state'
  if (base === 'credentials.json') return 'credentials-file'
  return null
}

function scanLine(text) {
  const hits = []
  for (const { rule, regex } of PATTERNS) {
    for (const match of text.matchAll(regex)) hits.push({ rule, value: match[0] })
  }
  for (const match of text.matchAll(QUOTED_ASSIGNMENT)) {
    if (!TEMPLATE_MARKER.test(match[2])) hits.push({ rule: 'password-assignment', value: match[2] })
  }
  const env = ENV_ASSIGNMENT.exec(text)
  if (env) hits.push({ rule: 'password-assignment', value: env[1] })
  return hits
}

function unquote(file) {
  if (!file.startsWith('"')) return file
  const bytes = []
  const inner = file.slice(1, -1)
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = inner[++i]
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(inner.slice(i, i + 3), 8))
      i += 2
    } else {
      bytes.push(({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 })[next] ?? next.charCodeAt(0))
    }
  }
  return Buffer.from(bytes).toString('utf8')
}

function scanPatch(patch) {
  const findings = []
  let commit = null
  let file = null
  let inHunk = false
  let line = 0
  for (const raw of String(patch).split('\n')) {
    if (raw.startsWith('\x01')) {
      commit = raw.slice(1, 13)
      file = null
      inHunk = false
    } else if (raw.startsWith('diff --git ')) {
      file = null
      inHunk = false
    } else if (!inHunk && raw.startsWith('+++ ')) {
      const target = unquote(raw.slice(4))
      file = target === '/dev/null' ? null : target.replace(/^b\//, '')
    } else if (raw.startsWith('@@')) {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      inHunk = Boolean(m)
      line = m ? Number(m[1]) : 0
    } else if (inHunk && raw.startsWith('+')) {
      if (file && path.posix.basename(file).toLowerCase() !== '.envrc') {
        for (const hit of scanLine(raw.slice(1))) {
          findings.push({ file, line, rule: hit.rule, value: redact(hit.value), ...(commit ? { commit } : {}) })
        }
      }
      line++
    }
  }
  return findings
}

function checkNames(files) {
  const seen = new Set()
  const out = []
  for (const file of files) {
    if (!file || seen.has(file)) continue
    seen.add(file)
    const reason = sensitiveName(file)
    if (reason) out.push({ file, reason })
  }
  return out
}

function git(cwd, args) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })
  if (result.error) fail('git could not run: ' + result.error.message)
  if (result.status !== 0) fail('git ' + args[0] + ' failed: ' + String(result.stderr).trim().split('\n')[0])
  return result.stdout
}

const PATCH_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-U0', '--src-prefix=a/', '--dst-prefix=b/']

function parseRange(range) {
  const parts = String(range).split('..')
  if (parts.length !== 2 || !parts.every(p => REF.test(p) && !p.includes('..'))) fail('--range must be <base>..<head>, two dots, plain ref names: ' + JSON.stringify(range))
  return parts
}

function scan(cwd, { range } = {}) {
  let names
  let patch
  if (range) {
    const [base, head] = parseRange(range)
    const spec = base + '..' + head
    names = git(cwd, ['log', '--no-merges', '--no-show-signature', '--name-only', '-z', '--diff-filter=d', '--format=', spec, '--']).split('\0')
    patch = git(cwd, ['log', '--no-merges', '--no-show-signature', '-p', ...PATCH_FLAGS, '--format=%x01%H', spec, '--'])
  } else {
    names = git(cwd, ['diff', '--cached', '--name-only', '-z', '--diff-filter=d', '--']).split('\0')
    patch = git(cwd, ['diff', '--cached', ...PATCH_FLAGS, '--'])
  }
  const files = checkNames(names.map(n => n.replace(/^\n+/, '')))
  const secrets = scanPatch(patch)
  return { clean: files.length === 0 && secrets.length === 0, files, secrets }
}

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--staged') out.staged = true
    else if (argv[i] === '--range') out.range = argv[++i] ?? fail('--range needs a value')
    else fail('usage: secret-gate.js --staged | --range <base>..<head>')
  }
  if (Boolean(out.staged) === Boolean(out.range)) fail('usage: secret-gate.js --staged | --range <base>..<head>')
  return out
}

function main(argv, cwd = process.cwd()) {
  const options = parseArgs(argv)
  return scan(cwd, options)
}

if (require.main === module) {
  try {
    const out = main(process.argv.slice(2))
    process.stdout.write(JSON.stringify(out, null, 2) + '\n')
    process.exit(out.clean ? 0 : 1)
  } catch (error) {
    process.stderr.write('secret-gate: ' + (error.userFacing ? error.message : String(error)) + '\n')
    process.exit(2)
  }
}

module.exports = { redact, sensitiveName, scanLine, scanPatch, checkNames, parseRange, scan, main }
