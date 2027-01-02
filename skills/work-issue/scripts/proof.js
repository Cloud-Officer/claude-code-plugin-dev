#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const net = require('node:net')
const { spawn, spawnSync } = require('node:child_process')
const { isTest } = require('../../review-pr/scripts/review-level.js')

const DEVICE_WAIT_S = 90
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
const OP_REF = /^op:\/\/[^\n\r\t"'`$\\|&<>;{}]+$/
const SECRET_KEY = /^PROOF_(PASSWORD|TOTP)_[A-Z0-9_]+$/
const BROKER_MAX_MS = 12 * 60 * 60 * 1000
const BROKER_ANSWER_MS = 180000
const BAD_REFERENCE = /isn't (?:an? (?:item|vault|section|field|file)|a valid)|could not (?:find|resolve) (?:the )?(?:item|vault|field|section)|does(?:n't| not) have an? (?:field|section|file)|invalid secret reference|more than one (?:item|vault) matches/i
const LOCKED = /authorization|dismissed|denied|locked|not (?:currently )?signed in|session expired|desktop app/i
const SKIPPED_BY_USER = 'None: 1password-locked: skipped by the user'

function fail(message, code) {
  const error = new Error(message)
  error.userFacing = true
  if (code) error.code = code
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
  const unmet = parsePrerequisites(env.PROOF_PREREQUISITES)
  return { enabled: missing.length === 0 && refused.length === 0, missing, refused, backend: env.PROOF_BACKEND || null, login, platforms: p, plans: Object.keys(accounts), unmet }
}

function parsePrerequisites(value) {
  return String(value ?? '').split(';').map(s => s.trim()).filter(Boolean).map(part => {
    const match = /^([a-z][a-z0-9_-]{0,31})=([a-z0-9-]+):\s*(\S[^\n\r]*)$/.exec(part)
    if (!match || !PREREQUISITE_CODES.includes(match[2])) fail('PROOF_PREREQUISITES entry ' + JSON.stringify(part) + ' is not name=<' + PREREQUISITE_CODES.join('|') + '>:<reason>')
    return { name: match[1], code: match[2], reason: match[3].trim(), none: 'None: ' + match[2] + ': ' + match[3].trim() }
  })
}

function refFor(env, name, kind) {
  if (!PLAN.test(String(name))) fail('account ' + JSON.stringify(name) + ' is not an account name')
  if (kind !== 'password' && kind !== 'otp') fail('secret kind must be password or otp')
  const key = (kind === 'password' ? 'PROOF_PASSWORD_' : 'PROOF_TOTP_') + suffix(name)
  const ref = String(env[key] ?? '')
  if (!ref) fail(key + ' is not set')
  if (!OP_REF.test(ref)) fail(key + ' must be a 1Password op:// reference')
  return { key, ref }
}

function seedRef(ref) {
  const [base, query = ''] = String(ref).split('?')
  const rest = query.split('&').filter(p => p && !/^attribute=otp$/i.test(p))
  return rest.length ? base + '?' + rest.join('&') : base
}

function opFailure(out) {
  const lines = String(out.stderr ?? '').split('\n').map(l => l.replace(/[^\x20-\x7e]/g, ' ').trim()).filter(Boolean)
  const line = (lines.find(l => l.startsWith('[ERROR]')) ?? lines[0] ?? '').replace(/^\[ERROR\]\s*(?:\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s*)?/, '').slice(0, 200)
  if (out.error?.code === 'ETIMEDOUT') return { code: '1password-locked', detail: 'the unlock prompt was not answered' }
  if (out.error?.code === 'ENOENT') return { code: 'op-failed', detail: 'the op command is not installed' }
  if (BAD_REFERENCE.test(line)) return { code: 'bad-reference', detail: line }
  if (!line || LOCKED.test(line)) return { code: '1password-locked', detail: line || 'is 1Password unlocked?' }
  return { code: 'op-failed', detail: line }
}

function secret(env, name, kind, { run = spawnSync } = {}) {
  const { key, ref } = refFor(env, name, kind)
  const target = kind === 'otp' && !/[?&]attribute=otp\b/.test(ref) ? ref + (ref.includes('?') ? '&' : '?') + 'attribute=otp' : ref
  const out = run('op', ['read', '--no-newline', target], { encoding: 'utf8', timeout: 30000 })
  if (out.status !== 0) {
    const { code, detail } = opFailure(out)
    fail(code + ': op read failed for ' + key + ' (' + detail + ')', code)
  }
  if (!String(out.stdout ?? '')) fail('bad-reference: 1Password returned no value for ' + key, 'bad-reference')
  return String(out.stdout)
}

function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '')
  if (!clean || /[^A-Z2-7]/.test(clean)) fail('the one-time password field is not a base32 secret or an otpauth:// URI')
  let bits = 0
  let value = 0
  const bytes = []
  for (const char of clean) {
    value = (value << 5) | alphabet.indexOf(char)
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

function totp(seed, now = Date.now()) {
  let secretText = String(seed).trim()
  let digits = 6
  let period = 30
  let algorithm = 'sha1'
  if (/^otpauth:\/\//i.test(secretText)) {
    const uri = new URL(secretText)
    secretText = uri.searchParams.get('secret') ?? ''
    digits = Number(uri.searchParams.get('digits') ?? 6)
    period = Number(uri.searchParams.get('period') ?? 30)
    algorithm = String(uri.searchParams.get('algorithm') ?? 'SHA1').toLowerCase()
  }
  if (![6, 7, 8].includes(digits) || !Number.isInteger(period) || period < 1 || period > 300 || !['sha1', 'sha256', 'sha512'].includes(algorithm)) fail('the otpauth:// URI has unsupported digits, period or algorithm')
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / period)))
  const mac = crypto.createHmac(algorithm, base32(secretText)).update(counter).digest()
  const offset = mac[mac.length - 1] & 0x0f
  const binary = mac.readUInt32BE(offset) & 0x7fffffff
  return String(binary % 10 ** digits).padStart(digits, '0')
}

function sessionPid(env) {
  const raw = String(env.CLAUDE_PID ?? '')
  return /^\d{2,10}$/.test(raw) ? Number(raw) : null
}

function brokerOn(env) {
  return sessionPid(env) !== null && !/^(off|0|false|no)$/i.test(String(env.PROOF_BROKER ?? ''))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function brokerSocket(env) {
  const pid = sessionPid(env)
  if (pid === null) fail('CLAUDE_PID is not set: the secret broker only runs inside Claude Code')
  const cache = env.XDG_CACHE_HOME || path.join(env.HOME || os.homedir(), '.cache')
  const dir = path.join(cache, 'co-dev', 'proof-broker')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const stat = fs.statSync(dir)
  if (!stat.isDirectory() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) fail(dir + ' is not a directory owned by you')
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700)
  return path.join(dir, pid + '.sock')
}

function secretRefs(env) {
  const refs = new Set()
  for (const [key, value] of Object.entries(env)) {
    const kind = SECRET_KEY.exec(key)
    if (!kind || !OP_REF.test(String(value))) continue
    refs.add(kind[1] === 'TOTP' ? seedRef(value) : String(value))
  }
  return [...refs]
}

function runAsync(bin, args, { input, timeout, signal } = {}) {
  return new Promise(resolve => {
    const child = spawn(bin, args, { signal, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let error
    const timer = setTimeout(() => {
      error = { code: 'ETIMEDOUT' }
      child.kill()
    }, timeout)
    const done = status => {
      clearTimeout(timer)
      resolve({ status, stdout, stderr, error })
    }
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.stdin.on('error', () => {})
    child.once('error', cause => {
      error ??= cause
      done(null)
    })
    child.once('close', status => done(error ? null : status))
    child.stdin.end(input)
  })
}

async function injectAll(refs, { run = runAsync, signal } = {}) {
  if (!refs.length) return new Map()
  for (const ref of refs) if (!OP_REF.test(ref)) fail('not a 1Password op:// reference')
  const template = refs.map((ref, i) => '<<' + i + '>>{{ ' + ref + ' }}<</' + i + '>>').join('\n') + '\n'
  const out = await run('op', ['inject'], { input: template, encoding: 'utf8', timeout: BROKER_ANSWER_MS - 10000, signal })
  if (out.status !== 0) {
    const { code, detail } = opFailure(out)
    fail(code + ': 1Password did not unlock or could not read a PROOF_* reference (' + detail + ')', code)
  }
  const text = String(out.stdout ?? '')
  const values = new Map()
  refs.forEach((ref, i) => {
    const match = new RegExp('<<' + i + '>>([\\s\\S]*?)<</' + i + '>>').exec(text)
    if (!match || !match[1]) fail('bad-reference: 1Password returned no value for a PROOF_* reference', 'bad-reference')
    values.set(ref, match[1])
  })
  return values
}

function serveBroker(env, { run = runAsync, now = Date.now, exit = code => process.exit(code), checkMs = 5000 } = {}) {
  const pid = sessionPid(env)
  const sock = brokerSocket(env)
  const started = now()
  const allowed = new Set(secretRefs(env))
  const values = new Map()
  const failed = new Map()

  const abort = new AbortController()
  let inflight = null

  const read = async refs => {
    try {
      for (const [ref, value] of await injectAll(refs, { run, signal: abort.signal })) values.set(ref, value)
    } catch (error) {
      if (error.code === 'bad-reference' && refs.length > 1) {
        for (const ref of refs) await read([ref])
        return
      }
      for (const ref of refs) failed.set(ref, { error: error.message, code: error.code })
    }
  }

  const resolve = async (refs, retry = false) => {
    if (retry && !inflight) failed.clear()
    while (inflight) await inflight
    const wanted = refs.filter(ref => !values.has(ref) && !failed.has(ref))
    if (!wanted.length) return
    inflight = read(wanted).finally(() => { inflight = null })
    await inflight
  }

  const answer = async request => {
    const refs = request?.warm === true ? request.refs : [request?.ref]
    if (!Array.isArray(refs) || !refs.every(ref => allowed.has(ref))) return { error: 'not a PROOF_* reference of this session', code: 'unknown-reference' }
    await resolve(refs, request.retry === true)
    const bad = refs.find(ref => failed.has(ref))
    if (bad !== undefined) return failed.get(bad)
    return request.warm === true ? { warmed: refs.length } : { value: values.get(refs[0]) }
  }

  const server = net.createServer(conn => {
    let buffer = ''
    let received = false
    conn.setEncoding('utf8')
    conn.on('error', () => {})
    conn.on('data', chunk => {
      if (received) return
      buffer += chunk
      if (!buffer.includes('\n')) {
        if (buffer.length > 65536) conn.destroy()
        return
      }
      received = true
      let request
      try {
        request = JSON.parse(buffer.slice(0, buffer.indexOf('\n')))
      } catch {
        return conn.end(JSON.stringify({ error: 'bad request' }) + '\n')
      }
      if (request?.stop === true) {
        conn.end(JSON.stringify({ stopped: true }) + '\n')
        return stop(0)
      }
      answer(request).then(reply => conn.end(JSON.stringify(reply) + '\n'), () => conn.destroy())
    })
  })

  let timer = null
  function stop(code) {
    clearInterval(timer)
    abort.abort()
    server.close()
    fs.rmSync(sock, { force: true })
    values.clear()
    exit(code)
  }

  return new Promise((ready, reject) => {
    const listen = () => server.listen(sock, () => {
      fs.chmodSync(sock, 0o600)
      timer = setInterval(() => {
        if (!alive(pid) || now() - started > BROKER_MAX_MS) stop(0)
      }, checkMs)
      timer.unref?.()
      process.once?.('SIGTERM', () => stop(0))
      ready({ sock, stop })
      setImmediate(() => resolve([...allowed]))
    })
    server.once('error', error => {
      if (error.code !== 'EADDRINUSE') return reject(error)
      const probe = net.connect(sock)
      probe.once('connect', () => {
        probe.destroy()
        exit(0)
        ready(null)
      })
      probe.once('error', () => {
        fs.rmSync(sock, { force: true })
        server.once('error', reject)
        listen()
      })
    })
    listen()
  })
}

function ask(sock, request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const conn = net.connect(sock)
    let buffer = ''
    const timer = setTimeout(() => {
      conn.destroy()
      reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    }, timeoutMs)
    conn.setEncoding('utf8')
    conn.once('connect', () => conn.write(JSON.stringify(request) + '\n'))
    conn.on('data', chunk => { buffer += chunk })
    conn.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    conn.once('end', () => {
      clearTimeout(timer)
      try {
        resolve(JSON.parse(buffer))
      } catch {
        reject(new Error('the secret broker sent no answer'))
      }
    })
  })
}

function startBroker(env) {
  const child = spawn(process.execPath, [__filename, 'broker'], { detached: true, stdio: 'ignore', env })
  child.unref()
}

async function askBroker(rawEnv, request, label, { start = startBroker, answerMs = BROKER_ANSWER_MS, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const sock = brokerSocket(rawEnv)
  const once = async () => {
    try {
      return await ask(sock, request, answerMs)
    } catch (error) {
      if (error.code === 'ETIMEDOUT') fail('1password-locked: 1Password did not answer within ' + Math.round(answerMs / 1000) + ' s for ' + label, '1password-locked')
      return null
    }
  }
  const startAndAsk = async () => {
    start(rawEnv)
    for (let i = 0; i < 50; i++) {
      await sleep(200)
      const reply = await once()
      if (reply !== null) return reply
    }
    return fail('the secret broker did not start')
  }
  let reply = await once() ?? await startAndAsk()
  if (reply.code === 'unknown-reference') {
    await ask(sock, { stop: true }, 5000).catch(() => {})
    reply = await startAndAsk()
  }
  if (reply.error !== undefined) fail(label + ': ' + reply.error + ' (1Password is asked once per Claude Code session; run proof.js broker warm --retry to ask again)', reply.code)
  return reply
}

async function brokered(rawEnv, env, name, kind, deps) {
  const { key, ref } = refFor(env, name, kind)
  const { value } = await askBroker(rawEnv, { ref: kind === 'otp' ? seedRef(ref) : ref }, key, deps)
  if (typeof value !== 'string') fail(key + ': no value')
  return kind === 'otp' ? totp(value) : value
}

async function warmBroker(rawEnv, { retry = false, ...deps } = {}) {
  const found = config(rawEnv)
  const needed = (found.profiles ?? [found]).some(p => p.enabled && p.login.startsWith('password'))
  if (!needed) return { warmed: 0, reason: 'no password login is configured' }
  if (!brokerOn(rawEnv)) return { warmed: 0, reason: 'the secret broker is off' }
  const { warmed } = await askBroker(rawEnv, { warm: true, refs: secretRefs(rawEnv), retry }, 'PROOF_* secrets', deps)
  return { warmed }
}

async function secretValue(rawEnv, env, name, kind) {
  if (brokerOn(rawEnv)) return brokered(rawEnv, env, name, kind)
  return secret(env, name, kind)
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

function openLink(link, platform, { run = spawnSync } = {}) {
  if (platform === 'web') return { link }
  const quoted = "'" + link.replace(/'/g, "'\\''") + "'"
  const [bin, args] = platform === 'ios'
    ? ['xcrun', ['simctl', 'openurl', 'booted', link]]
    : ['adb', ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d', quoted]]
  const out = run(bin, args, { encoding: 'utf8', timeout: 60000 })
  // `adb shell` always exits 0 on devices older than Android 7.
  const refused = /^Error:/m.test((out.stdout ?? '') + '\n' + (out.stderr ?? ''))
  if (out.status !== 0 || refused) fail(bin + ' could not open the link (is the ' + (platform === 'ios' ? 'simulator' : 'emulator') + ' running with the app installed?)')
  return { opened: true }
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

function takeDevice(env, holder, { now = Date.now } = {}) {
  const dir = path.join(lockDir(env), 'device')
  const owner = path.join(dir, 'owner')
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 })
  try {
    fs.mkdirSync(dir)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (deviceHolder(env) !== holder) {
      if (now() - (fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0) < LOCK_STALE_MS) return false
      fs.rmSync(dir, { recursive: true, force: true })
      try {
        fs.mkdirSync(dir)
      } catch (raced) {
        if (raced.code === 'EEXIST') return false
        throw raced
      }
    }
  }
  fs.writeFileSync(owner, holder)
  const at = new Date(now())
  fs.utimesSync(dir, at, at)
  return deviceHolder(env) === holder
}

function deviceHolder(env) {
  try {
    return fs.readFileSync(path.join(lockDir(env), 'device', 'owner'), 'utf8')
  } catch {
    return null
  }
}

function releaseDevice(env, holder) {
  if (deviceHolder(env) !== holder) return false
  fs.rmSync(path.join(lockDir(env), 'device'), { recursive: true, force: true })
  return true
}

function holderOf(cwd, branch) {
  if (!ISSUE_BRANCH.test(String(branch))) fail('device needs --branch, an issue branch')
  return gitOut(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim() + '#' + branch
}

function changedSince(cwd, sha, head) {
  if (!SHA.test(String(sha)) || !SHA.test(String(head))) fail('--sha and --head must be commit SHAs')
  const out = spawnSync('git', ['-C', cwd, 'diff', '--name-only', '--no-renames', '-z', sha, head, '--'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (out.status !== 0) return null
  return out.stdout.split('\0').filter(file => file && !isTest(file) && !DOC_FILE.test(file))
}

function proofLine({ backend, device, plans, sha, head, link, changed = null, checked = false }) {
  if (!SHA.test(String(sha)) || !SHA.test(String(head))) fail('--sha and --head must be commit SHAs')
  const short = String(sha).slice(0, 7)
  const where = [backend && backend + ' backend', device, plans && 'plan: ' + plans].filter(Boolean).join(' · ')
  const moved = !String(head).startsWith(String(sha)) && !String(sha).startsWith(String(head))
  const stale = moved && (changed === null || (changed.length > 0 && !checked))
  const line = where + ', commit `' + short + '`: ' + (link ? '[screens on the issue](' + link + ')' : 'on the issue')
  if (moved && !stale) return line + ' (no captured screen changed up to `' + String(head).slice(0, 7) + '`)'
  return stale ? line + ' — **out of date**: captured at `' + short + '`, the branch is now at `' + String(head).slice(0, 7) + '`' : line
}

const NONE_CODES = ['build-failed', 'device-failed', 'backend-down', 'login-failed', 'no-login-email', '1password-locked', 'account-locked', 'screen-unreachable']
const PREREQUISITE_CODES = NONE_CODES.filter(code => code !== '1password-locked')

function visualProofSection(markdown) {
  const text = String(markdown).replace(/\r\n/g, '\n')
  const match = /^## Visual proof[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)
  let body = match ? match[1] : text
  let previous
  do {
    previous = body
    body = body.replace(/<!--[\s\S]*?(?:-->|(?![\s\S]))/g, '')
  } while (body !== previous)
  return body.trim()
}

function checkProof(markdown, { uiChange = true } = {}) {
  const body = visualProofSection(markdown)
  if (!body) fail('the Visual proof section is empty')
  if (/^Pending:/.test(body)) fail('the Visual proof is still Pending: capture the screens (or ask the user to unlock 1Password) and replace it with the proof.js line output first')
  if (/^Skipped:/.test(body)) {
    if (uiChange && !/^Skipped: (proof not configured|refused)/.test(body)) fail('a UI change cannot skip the proof unless proof is not configured or refused')
    return { ok: true, kind: 'skipped' }
  }
  const none = /^None: ([a-z0-9-]+): \S/.exec(body)
  if (/^None:/.test(body)) {
    if (none?.[1] === '1password-locked' && body.replace(/\.$/, '') !== SKIPPED_BY_USER) fail('a locked 1Password is not a reason to skip the proof: ask the user to unlock it, and write "' + SKIPPED_BY_USER + '" only when they choose to skip')
    if (!none || !NONE_CODES.includes(none[1])) fail('None: needs a failure code (None: <' + NONE_CODES.join('|') + '>: <what failed>); a proof that was not attempted is not a failure')
    return { ok: true, kind: 'none', code: none[1] }
  }
  if (/commit `[0-9a-f]{7}`/.test(body)) return { ok: true, kind: 'captured', stale: /out of date/.test(body) }
  fail('the Visual proof section holds neither a proof.js line, a Skipped: reason nor a None: failure code')
}

const ISSUE_BRANCH = /^(?:issue-\d+|[A-Z][A-Z0-9]*-\d+)$/
const ARTIFACT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(apk|app)$/
const DOC_FILE = /(?:\.(?:md|mdx|rst|adoc)|(?:^|\/)LICENSE)$/
const FLOW = /^[a-z0-9][a-z0-9-]{0,63}$/
const GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/
const FLOW_MAX_S = 900

function gitOut(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 120000 })
  if (result.status !== 0) fail('git ' + args[0] + ' failed: ' + String(result.stderr || result.error || '').trim())
  return result.stdout
}

function artifactStore(cwd) {
  return path.join(gitOut(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'co-dev', 'proof-artifacts')
}

function keepArtifact(cwd, { branch, sha, file }) {
  if (!ISSUE_BRANCH.test(String(branch))) fail('--branch must be issue-<n> or a Jira key')
  if (!SHA.test(String(sha))) fail('--sha must be the commit SHA the artifact was built from')
  if (!ARTIFACT.test(path.basename(String(file ?? '')))) fail('the artifact must be an .apk or an .app')
  if (!fs.existsSync(file)) fail('no artifact at ' + JSON.stringify(file))
  const to = path.join(artifactStore(cwd), branch, sha, path.basename(file))
  fs.rmSync(path.dirname(to), { recursive: true, force: true })
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
  fs.cpSync(file, to, { recursive: true })
  return { path: to, sha }
}

function installArtifact(cwd, { file, head }, { run = spawnSync } = {}) {
  if (!SHA.test(String(head))) fail('--head must be the commit SHA the proof is for')
  const store = artifactStore(cwd)
  const resolved = path.resolve(String(file ?? ''))
  const parts = path.relative(store, resolved).split(path.sep)
  if (parts.length !== 3 || parts[0].startsWith('..') || !ISSUE_BRANCH.test(parts[0]) || !SHA.test(parts[1]) || !ARTIFACT.test(parts[2])) fail('install only takes an artifact kept with `proof.js artifact keep`')
  if (!fs.existsSync(resolved)) fail('no artifact at ' + JSON.stringify(resolved))
  const built = parts[1]
  if (!built.startsWith(String(head)) && !String(head).startsWith(built)) fail('the artifact was built from ' + built.slice(0, 7) + ' but the branch is at ' + String(head).slice(0, 7) + ': build it again')
  const out = resolved.endsWith('.apk')
    ? run('adb', ['install', '-r', resolved], { stdio: 'ignore', timeout: 300000 })
    : run('xcrun', ['simctl', 'install', 'booted', resolved], { stdio: 'ignore', timeout: 300000 })
  if (out.status !== 0) fail('installing the artifact failed (device-failed)')
  return { installed: resolved, sha: built }
}

function listFlows(cwd, ref = 'origin/HEAD') {
  if (!GIT_REF.test(String(ref))) fail('--ref is not a git ref')
  return gitOut(cwd, ['ls-tree', '--name-only', String(ref) + ':.co-dev/proof-flows']).split('\n').map(n => /^([a-z0-9][a-z0-9-]{0,63})\.sh$/.exec(n)?.[1]).filter(Boolean)
}

function runFlow(cwd, { name, ref = 'origin/HEAD', timeout = 300, args = [] }, { run = spawnSync, env = process.env } = {}) {
  if (!FLOW.test(String(name))) fail('flow name must match ' + FLOW)
  if (!GIT_REF.test(String(ref))) fail('--ref is not a git ref')
  const script = gitOut(cwd, ['show', String(ref) + ':.co-dev/proof-flows/' + name + '.sh'])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-flow-'))
  try {
    const file = path.join(dir, name + '.sh')
    fs.writeFileSync(file, script, { mode: 0o700 })
    const seconds = Math.min(Math.max(1, Number(timeout) || 300), FLOW_MAX_S)
    const out = run('bash', [file, ...args.map(String)], { cwd, env, stdio: 'ignore', timeout: seconds * 1000, killSignal: 'SIGKILL' })
    return { flow: name, status: out.status, timedOut: out.status === null }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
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

const SHOT = /^([A-Za-z0-9][A-Za-z0-9._-]{0,90})=(\/[^#\s]*)(?:#(.+))?$/
const GIT_BRANCH = /^@([A-Za-z0-9][A-Za-z0-9._/-]{0,200})$/
const OTP_INPUT = 'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="code" i]'

function parseShots(specs) {
  if (!Array.isArray(specs) || !specs.length) fail('list at least one shot: <name>=<path>[#<url-encoded script>] or @<branch>')
  return specs.map(spec => {
    const branch = GIT_BRANCH.exec(String(spec))
    if (branch) {
      if (branch[1].includes('..')) fail('branch ' + JSON.stringify(branch[1]) + ' is not a branch name')
      return { branch: branch[1] }
    }
    const shot = SHOT.exec(String(spec))
    if (!shot) fail('shot ' + JSON.stringify(spec) + ' is not <name>=<path>[#<url-encoded script>] or @<branch>')
    let script = null
    if (shot[3] !== undefined) {
      try {
        script = decodeURIComponent(shot[3])
      } catch {
        fail('the script of shot ' + JSON.stringify(shot[1]) + ' is not URL-encoded')
      }
    }
    return { name: shot[1], path: shot[2], script }
  })
}

function chromePath(env, { exists = file => fs.existsSync(file), which = bin => spawnSync('/usr/bin/which', [bin], { encoding: 'utf8' }) } = {}) {
  if (env.PROOF_CHROME) return env.PROOF_CHROME
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  if (exists(mac)) return mac
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const out = which(bin)
    if (out.status === 0 && String(out.stdout).trim()) return String(out.stdout).trim()
  }
  return fail('no Chrome found: set PROOF_CHROME')
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function chromeArgs(profile, { platform = process.platform, env = process.env } = {}) {
  const args = ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-gpu']
  if (platform === 'linux' && env.CI) args.push('--no-sandbox')
  return [...args, 'about:blank']
}

async function launchChrome(binary) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-chrome-'))
  const child = require('node:child_process').spawn(binary, chromeArgs(profile), { stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
  let gone = false
  const exited = new Promise(resolve => child.once('exit', () => { gone = true; resolve() }))
  const close = async () => {
    child.kill()
    await Promise.race([exited, sleep(5000)])
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  try {
    let port = null
    for (let i = 0; i < 300 && !port && !gone; i++) {
      await sleep(100)
      const file = path.join(profile, 'DevToolsActivePort')
      if (fs.existsSync(file)) port = Number(fs.readFileSync(file, 'utf8').split('\n')[0]) || null
    }
    if (!port) fail('Chrome did not start' + (stderr.trim() ? ': ' + stderr.trim().split('\n').slice(-3).join(' | ') : ''))
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    const page = pages.find(p => p.type === 'page')
    if (!page) fail('Chrome has no page')
    if (typeof globalThis.WebSocket !== 'function') fail('capture-web needs Node 22 or later (built-in WebSocket)')
    const ws = new globalThis.WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('cannot reach Chrome')) })
    let id = 0
    const pending = new Map()
    ws.onmessage = message => {
      const data = JSON.parse(message.data)
      if (data.id && pending.has(data.id)) {
        pending.get(data.id)(data)
        pending.delete(data.id)
      }
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id
      const timer = setTimeout(() => { pending.delete(n); reject(new Error('Chrome did not answer ' + method)) }, 30000)
      pending.set(n, data => { clearTimeout(timer); resolve(data.result ?? {}) })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
    return { send, close: async () => { ws.close(); await close() } }
  } catch (error) {
    await close()
    throw error
  }
}

function browserPage(send) {
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.value
  const settle = async () => {
    for (let i = 0; i < 60; i++) {
      await sleep(250)
      if (await evaluate('document.readyState') === 'complete') break
    }
    await sleep(750)
  }
  const go = async url => {
    await send('Page.navigate', { url })
    await settle()
  }
  const fill = (selector, value) => evaluate('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return false; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ' + JSON.stringify(value) + '); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true })()')
  const submit = async selector => {
    const before = await evaluate('location.href')
    await evaluate('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); el.form.requestSubmit() })()')
    for (let i = 0; i < 60; i++) {
      await sleep(250)
      if (await evaluate('location.href') !== before) break
    }
    await settle()
  }
  const has = async selector => Boolean(await evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')'))
  return { evaluate, go, fill, submit, has }
}

async function signIn(page, base, signInPath, email, secretOf) {
  await page.go(new URL(signInPath, base).href)
  if (!(await page.has('input[type="password"]'))) fail('no password field at ' + signInPath + ': check --sign-in')
  if (!(await page.fill('input[type="email"], input[name*="email" i]', email))) fail('no email field at ' + signInPath)
  await page.fill('input[type="password"]', await secretOf('password'))
  await page.submit('input[type="password"]')
  if (!(await page.has('input[type="password"]')) && await page.has(OTP_INPUT)) {
    await page.fill(OTP_INPUT, await secretOf('otp'))
    await page.submit(OTP_INPUT)
  }
  const at = new URL(await page.evaluate('location.href'))
  if (at.pathname === new URL(signInPath, base).pathname || await page.has('input[type="password"]') || await page.has(OTP_INPUT)) {
    fail('sign-in was rejected (still on ' + at.pathname + '): check PROOF_ACCOUNTS and the 1Password item; do not retry')
  }
  return at.pathname
}

async function captureWeb(rawEnv, { profile, plan, out, width = 1280, signInPath, shots, session, cwd = process.cwd() }, deps = {}) {
  const env = scoped(rawEnv, profile)
  const url = env.PROOF_WEB_URL
  if (!url) fail('PROOF_WEB_URL is not set')
  if (PROD.test(String(env.PROOF_BACKEND ?? ''))) fail('PROOF_BACKEND is production')
  if (forbidden(env, url)) fail('PROOF_WEB_URL is on a host in PROOF_FORBIDDEN_HOSTS')
  const signInAt = signInPath || env.PROOF_WEB_SIGN_IN
  if (!signInAt || !String(signInAt).startsWith('/')) fail('pass --sign-in <path> or set PROOF_WEB_SIGN_IN (for example /users/sign_in)')
  if (!out || !fs.statSync(out, { throwIfNoEntry: false })?.isDirectory()) fail('--out must be an existing folder')
  const steps = parseShots(shots)
  const email = account(env, plan)
  const saved = session && fs.existsSync(session) ? JSON.parse(fs.readFileSync(session, 'utf8')) : null
  const secretOf = async kind => {
    if (kind === 'otp' && !env['PROOF_TOTP_' + suffix(plan)]) fail('the app asks for a one-time code: set PROOF_LOGIN=password+totp and PROOF_TOTP_' + suffix(plan))
    return (deps.secretValue ?? secretValue)(rawEnv, env, plan, kind)
  }
  const browser = await (deps.launch ?? launchChrome)(chromePath(env, deps))
  const done = []
  let branch = null
  try {
    await browser.send('Page.enable')
    await browser.send('Runtime.enable')
    await browser.send('Emulation.setDeviceMetricsOverride', { width: Number(width) || 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.send('Network.enable')
    const page = browserPage(browser.send)
    let landed
    if (saved) {
      await browser.send('Network.setCookies', { cookies: saved })
      await page.go(url)
      landed = new URL(await page.evaluate('location.href')).pathname
      if (landed === new URL(signInAt, url).pathname) fail('the saved session has expired: delete ' + session + ' to sign in again, which asks for 1Password approval')
    } else {
      landed = await signIn(page, url, signInAt, email, secretOf)
      if (session) fs.writeFileSync(session, JSON.stringify((await browser.send('Network.getAllCookies')).cookies ?? []), { mode: 0o600 })
    }
    for (const step of steps) {
      if (step.branch) {
        git(cwd, ['checkout', '-q', step.branch])
        branch = step.branch
        await sleep(Number(deps.reloadMs ?? 4000))
        continue
      }
      await page.go(new URL(step.path, url).href)
      if (step.script) {
        await page.evaluate(step.script)
        await sleep(800)
      }
      const shot = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
      const file = path.join(out, step.name + '.png')
      fs.writeFileSync(file, Buffer.from(shot.data, 'base64'))
      done.push({ file, path: new URL(await page.evaluate('location.href')).pathname, branch })
    }
    return { signed_in: landed, shots: done, branch }
  } finally {
    await browser.close()
  }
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
      const value = await secretValue(rawEnv, env, f._[0], f._[1])
      if (f.into === 'ios-pasteboard') {
        toIosPasteboard(value)
        return { copied: true }
      }
      if (f.into !== undefined) fail('--into only accepts ios-pasteboard')
      return { value }
    }
    case 'broker': {
      if (f._[0] === 'stop') {
        try {
          return await ask(brokerSocket(rawEnv), { stop: true }, 5000)
        } catch {
          return { stopped: false }
        }
      }
      if (f._[0] === 'warm') return warmBroker(rawEnv, { retry: f.retry === true })
      if (f._[0] !== undefined) fail('usage: proof.js broker warm [--retry] | broker stop')
      await serveBroker(rawEnv)
      return new Promise(() => {})
    }
    case 'account': return { email: account(env, f._[0]) }
    case 'capture-web': return captureWeb(rawEnv, { profile: f.profile === true ? undefined : f.profile, plan: f.account, out: f.out, width: f.width, signInPath: f['sign-in'], session: f.session === true ? undefined : f.session, shots: f._ })
    case 'extract': return extract(env, readStdin(), { to: f.to, since: f.since }) ?? { code: null, link: null }
    case 'rewrite': {
      if (f._.length) fail('rewrite reads the link on stdin, never as an argument')
      if (f.platform === undefined || f.platform === true) fail('rewrite needs --platform ios, android or web')
      return openLink(rewrite(env, fs.readFileSync(0, 'utf8').trim(), f.platform), f.platform)
    }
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
    case 'line': return { line: proofLine({ backend: f.backend, device: f.device, plans: f.plans, sha: f.sha, head: f.head, link: f.link, changed: changedSince(process.cwd(), f.sha, f.head), checked: f.checked === true }) }
    case 'changed': {
      const files = changedSince(process.cwd(), f.sha, f.head)
      if (files === null) fail('git does not know one of these commits: capture the screens again')
      return { files }
    }
    case 'device': {
      const holder = holderOf(process.cwd(), f.branch)
      if (f._[0] === 'release') return { released: releaseDevice(env, holder) }
      if (f._[0] !== 'acquire') fail('usage: proof.js device acquire --branch <branch> [--wait <s>] | device release --branch <branch>')
      const deadline = Date.now() + 1000 * Math.min(Number(f.wait) || DEVICE_WAIT_S, 540)
      while (!takeDevice(env, holder)) {
        if (Date.now() > deadline) return { acquired: false }
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
      return { acquired: true }
    }
    case 'check': return checkProof(f.file && f.file !== true ? fs.readFileSync(f.file, 'utf8') : fs.readFileSync(0, 'utf8'), { uiChange: f['no-ui'] !== true })
    case 'shrink': return shrink(f._, { width: Number(f.width) || 390 })
    case 'publish-github': return publishGithub(process.cwd(), { issue: f.issue, sha: f.sha, files: f._ })
    case 'publish-jira': return publishJira(env, { key: f.key, files: f._ })
    case 'artifact': {
      if (f._[0] === 'keep') return keepArtifact(process.cwd(), { branch: f.branch, sha: f.sha, file: f._[1] })
      if (f._[0] === 'install') return installArtifact(process.cwd(), { file: f._[1], head: f.head })
      return fail('usage: proof.js artifact keep --branch <branch> --sha <sha> <path> | artifact install --head <sha> <path>')
    }
    case 'flow': {
      if (f._[0] === 'list') return { flows: listFlows(process.cwd(), f.ref === true ? undefined : f.ref) }
      if (f._[0] === 'run') return runFlow(process.cwd(), { name: f._[1], ref: f.ref === true ? undefined : f.ref, timeout: f.timeout, args: f._.slice(2) })
      return fail('usage: proof.js flow list [--ref <ref>] | flow run <name> [--ref <ref>] [--timeout <s>] [args...]')
    }
    default: return fail('usage: proof.js [--profile <name>] config | secret <account> password|otp [--into ios-pasteboard] | broker warm [--retry] | broker stop | account <plan> | capture-web --account <plan> --out <dir> [--sign-in <path>] [--width <px>] [--session <file>] <name>=<path>[#<url-encoded script>] | @<branch> ... | extract --to <email> --since <iso> < messages.json | rewrite --platform ios|android|web < link.txt | lock acquire|release --plan <plan> | device acquire|release --branch <branch> | changed --sha <sha> --head <sha> | line --backend --device --plans --sha --head [--link] [--checked] | check [--file <md>] [--no-ui] < pr-body.md | shrink <png>... | publish-github --issue <n> --sha <sha> <file>... | publish-jira --key <KEY> <file>... | artifact keep|install ... | flow list|run ...')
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

module.exports = { parsePrerequisites, keepArtifact, installArtifact, listFlows, runFlow, checkProof, visualProofSection, NONE_CODES, config, scoped, forbidden, secret, secretValue, parseShots, chromePath, chromeArgs, signIn, captureWeb, brokered, serveBroker, warmBroker, opFailure, runAsync, brokerSocket, brokerOn, secretRefs, seedRef, injectAll, totp, ask, toIosPasteboard, parseAccounts, account, extract, rewrite, openLink, acquire, release, lockPath, takeDevice, releaseDevice, DEVICE_WAIT_S, changedSince, proofLine, publishGithub, publishJira, shrink, flags, main }
