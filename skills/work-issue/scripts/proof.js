#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')

const PLAN = /^[a-z][a-z0-9_-]{0,31}$/
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|gif|mp4)$/
const SHA = /^[0-9a-f]{7,40}$/
const NAME = /^[A-Za-z0-9._-]+$/
const ISSUE = /^\d+$/
const JIRA_KEY = /^[A-Z][A-Z0-9]*-\d+$/
const DEFAULT_CODE = '\\b(\\d{6})\\b'
const DEFAULT_LINK = '(https?://[^\\s<>"\')\\]]+|[a-z][a-z0-9+.-]*://[^\\s<>"\')\\]]+)'
const LOCK_STALE_MS = 10 * 60 * 1000
const BRANCH = 'pr-proof'
const LOGINS = ['email', 'email-code', 'email-link', 'password', 'password+totp']
const PROD = /^prod(uction)?$/i
const OP_REF = /^op:\/\/[^\n\r\t"'`$\\|&<>;]+$/

function fail(message) {
  const error = new Error(message)
  error.userFacing = true
  throw error
}

function suffix(name) {
  return String(name).toUpperCase().replace(/-/g, '_')
}

function profiles(env) {
  return String(env.PROOF_PROFILES ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

function scoped(env, profile) {
  if (profile === undefined || profile === null || profile === true) {
    if (profiles(env).length) fail('this repository has profiles (' + profiles(env).join(', ') + '): pass --profile <name>')
    return env
  }
  if (!PLAN.test(String(profile)) || !profiles(env).includes(profile)) fail('profile ' + JSON.stringify(profile) + ' is not in PROOF_PROFILES')
  const tail = '_' + suffix(profile)
  const out = { ...env }
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('PROOF_') && key.endsWith(tail)) out[key.slice(0, -tail.length)] = value
  }
  return out
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function forbidden(env, url) {
  const host = hostOf(url)
  if (!host) return false
  return String(env.PROOF_FORBIDDEN_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
    .some(f => host === f || host.endsWith('.' + f))
}

function platforms(env) {
  const ios = env.PROOF_IOS_SCHEME ? { scheme: env.PROOF_IOS_SCHEME, config: env.PROOF_IOS_CONFIG || null, device: env.PROOF_IOS_DEVICE || null } : null
  const android = env.PROOF_ANDROID_VARIANT ? { variant: env.PROOF_ANDROID_VARIANT, avd: env.PROOF_ANDROID_AVD || null } : null
  const web = env.PROOF_WEB_URL ? { start: env.PROOF_WEB_START || null, url: env.PROOF_WEB_URL } : null
  return { ios, android, web }
}

function parseAccounts(value) {
  const accounts = {}
  for (const part of String(value ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const at = part.indexOf('=')
    const plan = part.slice(0, at).trim()
    const email = part.slice(at + 1).trim()
    if (at < 1 || !PLAN.test(plan) || !EMAIL.test(email)) fail('PROOF_ACCOUNTS entry ' + JSON.stringify(part) + ' is not plan=email')
    accounts[plan] = email
  }
  return accounts
}

function loginOf(env) {
  const login = env.PROOF_LOGIN || 'email'
  if (!LOGINS.includes(login)) fail('PROOF_LOGIN must be one of ' + LOGINS.join(', '))
  return login
}

function config(rawEnv, profile) {
  if (profile === undefined && profiles(rawEnv).length) {
    const each = profiles(rawEnv).map(name => ({ profile: name, ...config(rawEnv, name) }))
    return { enabled: each.some(p => p.enabled), profiles: each }
  }
  const env = profile === undefined ? rawEnv : scoped(rawEnv, profile)
  const p = platforms(env)
  const missing = []
  const refused = []
  if (!env.PROOF_BACKEND) missing.push('PROOF_BACKEND')
  if (!p.ios && !p.android && !p.web) missing.push('PROOF_IOS_SCHEME, PROOF_ANDROID_VARIANT or PROOF_WEB_URL')
  if (!env.PROOF_ACCOUNTS) missing.push('PROOF_ACCOUNTS')
  if (PROD.test(String(env.PROOF_BACKEND ?? ''))) refused.push('PROOF_BACKEND is production')
  if (p.web && forbidden(env, p.web.url)) refused.push('PROOF_WEB_URL is on a host in PROOF_FORBIDDEN_HOSTS')

  const login = loginOf(env)
  let accounts = {}
  if (env.PROOF_ACCOUNTS) accounts = parseAccounts(env.PROOF_ACCOUNTS)
  for (const name of Object.keys(accounts)) {
    if (login.startsWith('password') && !env['PROOF_PASSWORD_' + suffix(name)]) missing.push('PROOF_PASSWORD_' + suffix(name))
    if (login === 'password+totp' && !env['PROOF_TOTP_' + suffix(name)]) missing.push('PROOF_TOTP_' + suffix(name))
  }
  return { enabled: missing.length === 0 && refused.length === 0, missing, refused, backend: env.PROOF_BACKEND || null, login, platforms: p, plans: Object.keys(accounts) }
}

function secret(env, name, kind, { run = spawnSync } = {}) {
  if (!PLAN.test(String(name))) fail('account ' + JSON.stringify(name) + ' is not an account name')
  if (kind !== 'password' && kind !== 'otp') fail('secret kind must be password or otp')
  const key = (kind === 'password' ? 'PROOF_PASSWORD_' : 'PROOF_TOTP_') + suffix(name)
  const ref = String(env[key] ?? '')
  if (!ref) fail(key + ' is not set')
  if (!OP_REF.test(ref)) fail(key + ' must be a 1Password op:// reference')
  const target = kind === 'otp' && !/[?&]attribute=otp\b/.test(ref) ? ref + (ref.includes('?') ? '&' : '?') + 'attribute=otp' : ref
  const out = run('op', ['read', '--no-newline', target], { encoding: 'utf8', timeout: 30000 })
  if (out.status !== 0 || !String(out.stdout ?? '')) fail('op read failed for ' + key + ' (is 1Password unlocked?)')
  return String(out.stdout)
}

function toIosPasteboard(value, { run = spawnSync } = {}) {
  const out = run('xcrun', ['simctl', 'pbcopy', 'booted'], { input: value, timeout: 15000 })
  if (out.status !== 0) fail('xcrun simctl pbcopy failed (is a simulator booted?)')
}

function account(env, plan) {
  if (!PLAN.test(String(plan))) fail('plan ' + JSON.stringify(plan) + ' is not a plan name')
  const accounts = parseAccounts(env.PROOF_ACCOUNTS)
  if (!accounts[plan]) fail('no account for plan ' + JSON.stringify(plan) + ' in PROOF_ACCOUNTS (plans: ' + Object.keys(accounts).join(', ') + ')')
  return accounts[plan]
}

function pattern(source, fallback, label) {
  try {
    return new RegExp(source || fallback, 'i')
  } catch {
    return fail(label + ' is not a valid regular expression')
  }
}

function recipients(message) {
  const to = Array.isArray(message?.to) ? message.to.join(',') : String(message?.to ?? '')
  return to.toLowerCase()
}

function extract(env, messages, { to, since }) {
  if (!EMAIL.test(String(to))) fail('--to must be an email address')
  const after = Date.parse(since)
  if (Number.isNaN(after)) fail('--since must be a date')
  if (!Array.isArray(messages)) fail('stdin must be a JSON array of messages with to, date and body')

  const codeRe = pattern(env.PROOF_CODE_PATTERN, DEFAULT_CODE, 'PROOF_CODE_PATTERN')
  const linkRe = pattern(env.PROOF_LINK_PATTERN, DEFAULT_LINK, 'PROOF_LINK_PATTERN')
  const wanted = String(to).toLowerCase()

  const fresh = messages
    .filter(m => recipients(m).includes(wanted) && Date.parse(m?.date) >= after)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))

  for (const message of fresh) {
    const body = String(message.body ?? '')
    const code = codeRe.exec(body)
    const link = linkRe.exec(body)
    if (code || link) return { code: code ? code[1] ?? code[0] : null, link: link ? link[1] ?? link[0] : null, date: message.date }
  }
  return null
}

function rewrite(env, link, platform) {
  if (platform !== undefined && !['ios', 'android', 'web'].includes(platform)) fail('--platform must be ios, android or web')
  const rules = (platform && env['PROOF_LINK_REWRITE_' + platform.toUpperCase()]) ?? env.PROOF_LINK_REWRITE
  const value = String(link ?? '')
  if (!value || /[\s"'`<>\\]/.test(value)) fail('the link has characters a link cannot have')

  let out = value
  for (const rule of String(rules ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const at = rule.indexOf('=>')
    if (at < 1) fail('PROOF_LINK_REWRITE rule ' + JSON.stringify(rule) + ' is not from=>to')
    const from = rule.slice(0, at)
    if (out.startsWith(from)) {
      out = rule.slice(at + 2) + out.slice(from.length)
      break
    }
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(out) || /^(javascript|data|file):/i.test(out)) fail('the rewritten link is not an app or web link')
  if (forbidden(env, out)) fail('the rewritten link points at a host in PROOF_FORBIDDEN_HOSTS')
  return out
}

function lockDir(env) {
  const cache = env.XDG_CACHE_HOME || path.join(env.HOME || os.homedir(), '.cache')
  return path.join(cache, 'co-dev', 'proof-locks')
}

function lockPath(env, email) {
  return path.join(lockDir(env), crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 32))
}

function acquire(env, email, { now = Date.now } = {}) {
  if (!EMAIL.test(String(email))) fail('lock needs an email address')
  const dir = lockPath(env, email)
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  try {
    fs.mkdirSync(dir)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const age = now() - fs.statSync(dir).mtimeMs
    if (age < LOCK_STALE_MS) return false
    fs.rmSync(dir, { recursive: true, force: true })
    fs.mkdirSync(dir)
  }
  fs.writeFileSync(path.join(dir, 'owner'), String(process.pid))
  return true
}

function release(env, email) {
  fs.rmSync(lockPath(env, email), { recursive: true, force: true })
}

function proofLine({ backend, device, plans, sha, head, link }) {
  if (!SHA.test(String(sha)) || !SHA.test(String(head))) fail('--sha and --head must be commit SHAs')
  const short = String(sha).slice(0, 7)
  const where = [backend && backend + ' backend', device, plans && 'plan: ' + plans].filter(Boolean).join(' · ')
  const stale = !String(head).startsWith(String(sha)) && !String(sha).startsWith(String(head))
  const line = '**Visual proof** (' + where + ', commit `' + short + '`): ' + (link ? '[screens on the issue](' + link + ')' : 'on the issue')
  return stale ? line + ' — **out of date**: captured at `' + short + '`, the branch is now at `' + String(head).slice(0, 7) + '`' : line
}

function git(cwd, args, options = {}) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120000, ...options })
  if (result.status !== 0) fail('git ' + args[0] + ' failed: ' + String(result.stderr || result.error || '').trim())
  return result.stdout.trim()
}

function ownerRepo(cwd) {
  const url = git(cwd, ['config', '--get', 'remote.origin.url'])
  const match = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(url)
  if (!match || !NAME.test(match[1]) || !NAME.test(match[2])) fail('origin is not a GitHub repository')
  return { owner: match[1], repo: match[2] }
}

function checkFiles(files) {
  if (!files.length) fail('no files given')
  for (const file of files) {
    if (!FILE.test(path.basename(file))) fail(JSON.stringify(path.basename(file)) + ' is not a .png, .gif or .mp4 name made of letters, digits, dot, dash or underscore')
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) fail(JSON.stringify(file) + ' does not exist')
  }
}

function publishGithub(cwd, { issue, sha, files, push = true, sign }) {
  if (!ISSUE.test(String(issue))) fail('--issue must be a GitHub issue number')
  if (!SHA.test(String(sha))) fail('--sha must be a commit SHA')
  checkFiles(files)
  const { owner, repo } = ownerRepo(cwd)
  const folder = 'issue-' + issue + '/' + String(sha).slice(0, 7)

  for (let attempt = 0; attempt < 2; attempt++) {
    const parent = spawnSync('git', ['-C', cwd, 'ls-remote', '--exit-code', 'origin', 'refs/heads/' + BRANCH], { encoding: 'utf8', timeout: 60000 })
    let base = null
    if (parent.status === 0) {
      git(cwd, ['fetch', '--quiet', 'origin', 'refs/heads/' + BRANCH])
      base = git(cwd, ['rev-parse', 'FETCH_HEAD'])
    }

    const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proof-index-')), 'index')
    const env = { ...process.env, GIT_INDEX_FILE: index }
    try {
      if (base) git(cwd, ['read-tree', base], { env })
      for (const file of files) {
        const blob = git(cwd, ['hash-object', '-w', '--', path.resolve(file)])
        git(cwd, ['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + folder + '/' + path.basename(file)], { env })
      }
      const tree = git(cwd, ['write-tree'], { env })
      const signing = sign ?? spawnSync('git', ['-C', cwd, 'config', '--bool', 'commit.gpgsign'], { encoding: 'utf8' }).stdout.trim() === 'true'
      const args = ['commit-tree', tree, ...(base ? ['-p', base] : []), ...(signing ? ['-S'] : []), '-m', 'Visual proof for #' + issue + ' at ' + String(sha).slice(0, 7)]
      const commit = git(cwd, args)

      if (push) {
        const pushed = spawnSync('git', ['-C', cwd, 'push', '--quiet', 'origin', commit + ':refs/heads/' + BRANCH], { encoding: 'utf8', timeout: 120000 })
        if (pushed.status !== 0) {
          if (attempt === 0 && /non-fast-forward|fetch first|rejected/.test(pushed.stderr)) continue
          fail('git push failed: ' + String(pushed.stderr).trim())
        }
      }

      return files.map(file => ({
        file: path.basename(file),
        url: 'https://github.com/' + owner + '/' + repo + '/blob/' + commit + '/' + folder + '/' + path.basename(file) + '?raw=true',
      }))
    } finally {
      fs.rmSync(path.dirname(index), { recursive: true, force: true })
    }
  }
  return fail('the pr-proof branch kept moving; try again')
}

async function publishJira(env, { key, files, fetchImpl = fetch }) {
  if (!JIRA_KEY.test(String(key))) fail('--key must be a Jira key such as DEV-123')
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?\/?$/.test(String(env.JIRA_URL ?? ''))) fail('JIRA_URL must be an https URL with no path')
  if (!env.JIRA_EMAIL || !env.JIRA_API_TOKEN) fail('JIRA_EMAIL and JIRA_API_TOKEN are required')
  checkFiles(files)

  const base = String(env.JIRA_URL).replace(/\/$/, '')
  const form = new FormData()
  for (const file of files) form.append('file', new Blob([fs.readFileSync(file)]), path.basename(file))

  const response = await fetchImpl(base + '/rest/api/3/issue/' + key + '/attachments', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(env.JIRA_EMAIL + ':' + env.JIRA_API_TOKEN).toString('base64'), 'X-Atlassian-Token': 'no-check', Accept: 'application/json' },
    body: form,
  })
  if (!response.ok) fail('Jira refused the upload: HTTP ' + response.status)
  const attachments = await response.json()
  return attachments.map(a => ({ file: a.filename, id: a.id, url: base + '/rest/api/3/attachment/content/' + a.id }))
}

function shrink(files, { width = 390, has = bin => spawnSync('/usr/bin/which', [bin], { stdio: 'ignore' }).status === 0, run = spawnSync } = {}) {
  const done = []
  for (const file of files) {
    if (!/\.png$/i.test(file) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) fail(JSON.stringify(file) + ' is not a PNG file')
    if (has('sips')) run('sips', ['--resampleWidth', String(width), file, '--out', file], { stdio: 'ignore', timeout: 30000 })
    if (has('pngquant')) run('pngquant', ['--force', '--skip-if-larger', '--quality=70-90', '--output', file, '--', file], { stdio: 'ignore', timeout: 30000 })
    done.push({ file, bytes: fs.statSync(file).size })
  }
  return done
}

function flags(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true
    else out._.push(argv[i])
  }
  return out
}

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8'))
  } catch {
    return fail('stdin is not JSON')
  }
}

async function main(argv, rawEnv = process.env) {
  const [command, ...rest] = argv
  const f = flags(rest)
  if (command === 'config') return config(rawEnv, f.profile === true ? undefined : f.profile)
  const env = ['account', 'extract', 'rewrite', 'lock', 'secret'].includes(command) ? scoped(rawEnv, f.profile) : rawEnv
  switch (command) {
    case 'secret': {
      const value = secret(env, f._[0], f._[1])
      if (f.into === 'ios-pasteboard') {
        toIosPasteboard(value)
        return { copied: true }
      }
      if (f.into !== undefined) fail('--into only accepts ios-pasteboard')
      return { value }
    }
    case 'account': return { email: account(env, f._[0]) }
    case 'extract': return extract(env, readStdin(), { to: f.to, since: f.since }) ?? { code: null, link: null }
    case 'rewrite': return { link: rewrite(env, f._[0], f.platform === true ? undefined : f.platform) }
    case 'lock': {
      const email = account(env, f.plan)
      if (f._[0] === 'release') {
        release(env, email)
        return { released: true }
      }
      const deadline = Date.now() + 1000 * Math.min(Number(f.wait) || 300, 900)
      while (!acquire(env, email)) {
        if (Date.now() > deadline) fail('the ' + f.plan + ' account is still locked by another run')
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
      return { locked: true }
    }
    case 'line': return { line: proofLine({ backend: f.backend, device: f.device, plans: f.plans, sha: f.sha, head: f.head, link: f.link }) }
    case 'shrink': return shrink(f._, { width: Number(f.width) || 390 })
    case 'publish-github': return publishGithub(process.cwd(), { issue: f.issue, sha: f.sha, files: f._ })
    case 'publish-jira': return publishJira(env, { key: f.key, files: f._ })
    default: return fail('usage: proof.js [--profile <name>] config | secret <account> password|otp [--into ios-pasteboard] | account <plan> | extract --to <email> --since <iso> < messages.json | rewrite <link> | lock acquire|release --plan <plan> | line --backend --device --plans --sha --head [--link] | shrink <png>... | publish-github --issue <n> --sha <sha> <file>... | publish-jira --key <KEY> <file>...')
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(out => {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n')
  }, error => {
    process.stderr.write('proof: ' + (error.userFacing ? error.message : String(error)) + '\n')
    process.exit(1)
  })
}

module.exports = { config, scoped, forbidden, secret, toIosPasteboard, parseAccounts, account, extract, rewrite, acquire, release, lockPath, proofLine, publishGithub, publishJira, shrink, flags, main }
