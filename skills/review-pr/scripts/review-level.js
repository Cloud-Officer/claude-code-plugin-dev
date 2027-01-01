#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const LEVELS = ['low', 'medium', 'high', 'xhigh']
const SHA = /^[0-9a-f]{40}$/
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
const MAX_LINES = 300
const MAX_CALLERS = 2
const MAX_BUFFER = 256 * 1024 * 1024

const IMPACT = { interfaces: 'high', soup: 'high', database: 'xhigh', risk: 'high', pii: 'high' }
const NONE = /^none(?:\.?$|\s*[.,;:(]|\s+[-–—]+\s)/i
const CONTRAST = /\b(?:but|except|however|although|though|unless|apart|aside|besides|yet|now)\b/i
const MIGRATION = /(?:^|\/)(?:migrate|migrations?|Migrations)\/|(?:^|\/)(?:schema\.rb|structure\.sql)$|\.(?:sql|prisma)$/
const SENSITIVE = new Set(['auth', 'authn', 'authz', 'authentication', 'authorization', 'oauth', 'oauth2', 'sso', 'saml', 'oidc', 'login', 'signin', 'sessions', 'password', 'passwords', 'credential', 'credentials', 'secret', 'secrets', 'crypto', 'encryption', 'permission', 'permissions', 'policies', 'security', 'acl', 'rbac', 'iam', 'mfa', 'totp', 'csrf', 'privacy', 'gdpr', 'hipaa', 'pii', 'phi', 'ephi'])
const MANIFEST = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Gemfile(?:\.lock)?|.*\.gemspec|composer\.(?:json|lock)|requirements.*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(?:\.lock)?|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|Podfile(?:\.lock)?|Package\.(?:swift|resolved)|pom\.xml|build\.gradle(?:\.kts)?|libs\.versions\.toml|.*\.csproj|packages\.lock\.json)$/
const LOCKFILE = /(?:\.lock|\.lockb|-lock\.(?:json|yaml)|\.sum|\.resolved|^npm-shrinkwrap\.json|^packages\.lock\.json)$/
const API_SPEC = /(?:^|[/._-])(?:openapi|swagger)(?:[._-]|$)|\.(?:proto|graphql|graphqls)$/i
const TEST_DIR = /(?:^|\/)(?:tests?|specs?|__tests__|androidTest|[A-Za-z]\w*Tests)\//
const TEST_FILE = /(?:[._-](?:test|spec)\.\w+|(?:Test|Tests|Spec)\.\w+)$|^test_/
const GENERATED = /(?:^|\/)(?:dist|vendor|node_modules|generated|__snapshots__)\/|\.min\.(?:js|css)$|\.(?:snap|map)$|\.(?:pb|generated|g)\.\w+$/
const DOC = /(?:\.(?:md|mdx|rst|adoc|txt)|(?:^|\/)LICENSE)$/
const PROMPT = /(?:^|\/)(?:(?:SKILL|CLAUDE|AGENTS)\.md$|(?:skills|agents|commands|prompts)\/.*\.(?:md|mdx|txt)$)/
const NOT_DOC = /(?:^|\/)(?:CMakeLists|robots)\.txt$/
const ASSET = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|icns|woff2?|ttf|otf|eot|mp[34]|mov|wav|pdf)$/i
const COPY = /(?:^|\/)(?:locales?|i18n|l10n|translations|[\w-]+\.lproj)\/.*\.(?:ya?ml|json|strings|stringsdict|po|pot|xliff|resx|properties)$|\.xcstrings$|(?:^|\/)values[\w-]*\/strings\.xml$/
const INDENTED = /(?:\.(?:py|ya?ml|haml|slim|pug|sass|styl|coffee|mk)|(?:^|\/)Makefile)$/
const DECLARATION = /(?:^|[\s(])(?:function\*?|def|class|module|interface|struct|enum|trait|protocol|func|fun|fn|type)\s+(?:self\.)?([A-Za-z_]\w{3,})|^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_]\w{3,})/

function defaults() {
  const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER })
  return { git: args => run('git', args), gh: args => run('gh', args), env: process.env, read: file => fs.readFileSync(file, 'utf8') }
}

const isPr = id => /^\d+$/.test(id)
const isBranch = id => !isPr(id) && BRANCH.test(id) && !id.includes('..')

const words = file => file.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/)
const isTest = file => TEST_DIR.test(file) || TEST_FILE.test(path.posix.basename(file))
const isManifest = file => MANIFEST.test(path.posix.basename(file))
const isNone = value => NONE.test(value) && !CONTRAST.test(value)
const isPassive = file => !isManifest(file) && !PROMPT.test(file) && !NOT_DOC.test(file) && (DOC.test(file) || ASSET.test(file) || COPY.test(file))

function withoutComments(text) {
  const [before, ...rest] = text.split('<!--')
  return before + rest.map(part => (part.includes('-->') ? part.slice(part.indexOf('-->') + 3) : part)).join('')
}

function impacts(body) {
  const text = withoutComments(String(body ?? '').replace(/\r/g, ''))
  const section = /^## Impact[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? ''
  const found = []
  let label = null

  for (const line of section.split('\n')) {
    const top = /^[-*]\s+\*\*([A-Za-z]+)[^*]*\*\*:?\s*(.*)$/.exec(line)
    if (top) label = top[1].toLowerCase()

    const value = (top ? top[2] : line).replace(/^\s*[-*]\s+/, '').replace(/^\*\*[^*]+:\*\*\s*/, '').trim()
    if (label in IMPACT && value && !isNone(value) && !/^\[.*\]$/.test(value)) found.push(label)
  }

  return [...new Set(found)]
}

function numstat(git, range, flags = []) {
  return git(['diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', ...flags, ...range]).split('\0').filter(Boolean).map(entry => {
    const [added, removed, ...name] = entry.split('\t')
    return { file: name.join('\t'), lines: (Number(added) || 0) + (Number(removed) || 0), binary: added === '-' }
  })
}

function changedSymbols(git, range, files) {
  if (!files.length) return []

  const symbols = new Map()
  let file = null

  for (const line of git(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', ...range, '--', ...files]).split('\n')) {
    const header = /^(?:---|\+\+\+) [ab]\/(.*?)\t?$/.exec(line)
    if (header) {
      file = header[1]
      continue
    }

    const code = /^@@ [^@]+ @@ ?(.*)$/.exec(line)?.[1] ?? (/^[+-]/.test(line) ? line.slice(1) : '')
    const match = DECLARATION.exec(code)
    if (match) symbols.set(match[1] ?? match[2], file)
  }

  return [...symbols]
}

function callers(git, head, symbol, own) {
  let out
  try {
    out = git(['grep', '-zwFI', '-e', symbol, head])
  } catch (error) {
    if (error.status === 1) return []
    throw error
  }

  const files = new Set()
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, text = ''] = line.split('\0')
    const file = ref.slice(head.length + 1)
    if (file === own || isTest(file) || isPassive(file) || GENERATED.test(file)) continue

    const match = DECLARATION.exec(text)
    if (match && (match[1] ?? match[2]) === symbol) return []
    files.add(file)
  }

  return [...files]
}

function changeRecord(branch, deps) {
  const file = path.join(deps.git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'co-dev', 'change-records', branch + '.md')
  try {
    return deps.read(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function readTarget(id, { issues, feature }, deps) {
  if (isPr(id)) {
    const view = JSON.parse(deps.gh(['pr', 'view', id, '--json', 'title,body,baseRefOid,headRefOid']))
    return { base: view.baseRefOid, head: view.headRefOid, bodies: [view.body], isFeature: /^feat\b/i.test(view.title ?? '') || /^\s*[-*] \[x\] New feature/im.test(view.body ?? '') }
  }

  const base = deps.git(['rev-parse', deps.git(['symbolic-ref', 'refs/remotes/origin/HEAD']).trim()]).trim()
  const head = deps.git(['rev-parse', '--verify', 'refs/heads/' + id]).trim()
  const missing = issues.filter(branch => changeRecord(branch, deps) === null)
  if (missing.length) throw new Error('no change record for ' + missing.join(', '))

  return { base, head, bodies: (issues.length ? issues : [id]).map(branch => changeRecord(branch, deps)), isFeature: feature || /^feat\b/im.test(deps.git(['log', '--format=%s', base + '..' + head])) }
}

function pick(pr, deps = defaults(), options = {}) {
  const id = String(pr)
  const override = String(deps.env.WORK_ISSUE_REVIEW ?? '').trim().toLowerCase()
  if (LEVELS.includes(override)) return { pr: isPr(id) ? Number(id) : id, level: override, reasons: ['WORK_ISSUE_REVIEW is ' + override] }
  if (override && override !== 'off') throw new Error('WORK_ISSUE_REVIEW must be off, ' + LEVELS.join(', '))

  const { base, head, bodies, isFeature } = readTarget(id, { issues: [], feature: false, ...options }, deps)
  if (!SHA.test(base) || !SHA.test(head)) throw new Error((isPr(id) ? 'PR ' : 'branch ') + id + ' has no valid base or head commit')

  const range = [deps.git(['merge-base', base, head]).trim(), head]
  const changes = numstat(deps.git, range)
  const respaced = new Map(numstat(deps.git, range, ['-b', '--ignore-blank-lines']).map(c => [c.file, c.lines]))
  const isFormatting = c => !c.binary && c.lines > 0 && !respaced.get(c.file) && !INDENTED.test(c.file)
  const code = changes.filter(c => !isPassive(c.file) && !isFormatting(c))
  const product = code.filter(c => !isTest(c.file) && !GENERATED.test(c.file) && !LOCKFILE.test(path.posix.basename(c.file)))
  const hits = []
  const hit = (level, reason) => hits.push({ level, reason })

  for (const label of new Set(bodies.flatMap(impacts))) hit(IMPACT[label], 'the ' + (isPr(id) ? 'PR body' : 'change record') + ' states an impact on ' + label)
  for (const { file } of product) {
    if (MIGRATION.test(file)) hit('xhigh', 'migration or schema: ' + file)
    if (words(file).some(w => SENSITIVE.has(w))) hit('xhigh', 'security or privacy path: ' + file)
    if (API_SPEC.test(file)) hit('high', 'API definition: ' + file)
  }
  for (const { file } of code) if (isManifest(file)) hit('high', 'dependency file: ' + file)
  if (isFeature) hit('high', 'new feature')

  const lines = product.reduce((sum, c) => sum + c.lines, 0)
  if (lines > MAX_LINES) hit('high', lines + ' changed lines')

  if (!hits.length) {
    for (const [symbol, own] of changedSymbols(deps.git, range, product.map(c => c.file))) {
      const used = callers(deps.git, head, symbol, own)
      if (used.length <= MAX_CALLERS) continue
      hit('high', symbol + ' is used in ' + used.length + ' other files')
      break
    }
  }

  if (!hits.length) hit(changes.length && !code.length ? 'low' : 'medium', changes.length && !code.length ? 'only docs, copy, assets or formatting' : 'contained change')

  const level = LEVELS[Math.max(...hits.map(h => LEVELS.indexOf(h.level)))]
  return { pr: isPr(id) ? Number(id) : id, level, reasons: hits.filter(h => h.level === level).map(h => h.reason) }
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    const feature = args.includes('--feature')
    const [id = '', ...issues] = args.filter(a => a !== '--feature')
    if (!(isPr(id) ? !issues.length && !feature : [id, ...issues].every(isBranch))) throw new Error('usage: review-level.js <PR> | <branch> [<issue branch>...] [--feature]')
    process.stdout.write(JSON.stringify(pick(id, defaults(), { issues, feature }), null, 2) + '\n')
  } catch (error) {
    process.stderr.write(error.message + '\n')
    process.exitCode = 1
  }
}

module.exports = { pick, impacts, isTest }
