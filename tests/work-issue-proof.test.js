'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const proof = require('../skills/work-issue/scripts/proof.js')

const ENV = {
  PROOF_BACKEND: 'rc',
  PROOF_IOS_SCHEME: 'App-RC',
  PROOF_ACCOUNTS: 'free=qa+free@example.com, paid=qa+paid@example.com',
}
const SINCE = '2026-12-07T10:00:00Z'
const mail = (to, date, body) => ({ to, date, body })
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'proof-'))

test('config reports what is set and what is missing', () => {
  const on = proof.config(ENV)
  assert.strictEqual(on.enabled, true)
  assert.deepStrictEqual(on.plans, ['free', 'paid'])
  assert.deepStrictEqual(on.platforms.ios, { scheme: 'App-RC', config: null, device: null })
  assert.strictEqual(on.platforms.web, null)

  const off = proof.config({ PROOF_BACKEND: 'rc' })
  assert.strictEqual(off.enabled, false)
  assert.ok(off.missing.includes('PROOF_ACCOUNTS'))
})

test('picks the account for a plan and rejects bad entries', () => {
  assert.strictEqual(proof.account(ENV, 'paid'), 'qa+paid@example.com')
  assert.throws(() => proof.account(ENV, 'gold'), /no account for plan "gold"/)
  assert.throws(() => proof.account(ENV, '$(id)'), /not a plan name/)
  assert.throws(() => proof.parseAccounts('free=not-an-email'), /not plan=email/)
})

test('extract prefers the newest mail to the exact account after the request', () => {
  const messages = [
    mail('qa+free@example.com', '2026-12-07T09:59:00Z', 'Your code is 111111'),
    mail('qa+paid@example.com', '2026-12-07T10:01:00Z', 'Your code is 222222'),
    mail('qa+free@example.com', '2026-12-07T10:00:30Z', 'Your code is 333333 or open https://app.example.com/login?t=abc'),
    mail(['someone@example.com', 'qa+free@example.com'], '2026-12-07T10:00:50Z', 'Code 444444'),
  ]
  assert.deepStrictEqual(proof.extract({}, messages, { to: 'qa+free@example.com', since: SINCE }), { code: '444444', link: null, date: '2026-12-07T10:00:50Z' })
  const older = messages.slice(0, 3)
  assert.deepStrictEqual(proof.extract({}, older, { to: 'qa+free@example.com', since: SINCE }), { code: '333333', link: 'https://app.example.com/login?t=abc', date: '2026-12-07T10:00:30Z' })
  assert.strictEqual(proof.extract({}, messages.slice(0, 1), { to: 'qa+free@example.com', since: SINCE }), null)
})

test('extract follows custom code and link patterns', () => {
  const env = { PROOF_CODE_PATTERN: 'code: ([A-Z0-9]{8})', PROOF_LINK_PATTERN: '(myapp://\\S+)' }
  const out = proof.extract(env, [mail('qa+free@example.com', '2026-12-07T10:02:00Z', 'code: AB12CD34 https://x.io myapp://login/xyz')], { to: 'qa+free@example.com', since: SINCE })
  assert.deepStrictEqual([out.code, out.link], ['AB12CD34', 'myapp://login/xyz'])
  assert.throws(() => proof.extract({ PROOF_CODE_PATTERN: '(' }, [], { to: 'qa+free@example.com', since: SINCE }), /not a valid regular expression/)
  assert.throws(() => proof.extract({}, [], { to: 'nope', since: SINCE }), /--to/)
})

test('rewrite applies the first matching rule and refuses unsafe links', () => {
  const env = { PROOF_LINK_REWRITE: 'https://app.example.com/=>myapp-rc://, https://www.example.com/=>https://rc.example.com/' }
  assert.strictEqual(proof.rewrite(env, 'https://app.example.com/login?t=abc'), 'myapp-rc://login?t=abc')
  assert.strictEqual(proof.rewrite(env, 'https://www.example.com/a'), 'https://rc.example.com/a')
  assert.strictEqual(proof.rewrite({}, 'https://other.io/x'), 'https://other.io/x')
  assert.throws(() => proof.rewrite({}, 'https://x.io/a b'), /cannot have/)
  assert.throws(() => proof.rewrite({}, 'https://x.io/"$(id)"'), /cannot have/)
  assert.throws(() => proof.rewrite({ PROOF_LINK_REWRITE: 'https://=>javascript://' }, 'https://x.io'), /not an app or web link/)
  assert.throws(() => proof.rewrite({ PROOF_LINK_REWRITE: 'nope' }, 'https://x.io'), /from=>to/)
})

test('one run at a time per account, and a stale lock is taken over', () => {
  const env = { XDG_CACHE_HOME: tmp() }
  let clock = Date.now()
  const now = () => clock
  assert.strictEqual(proof.acquire(env, 'qa+free@example.com', { now }), true)
  assert.strictEqual(proof.acquire(env, 'qa+free@example.com', { now }), false)
  assert.strictEqual(proof.acquire(env, 'qa+paid@example.com', { now }), true)
  clock += 11 * 60 * 1000
  assert.strictEqual(proof.acquire(env, 'qa+free@example.com', { now }), true)
  proof.release(env, 'qa+free@example.com')
  assert.strictEqual(fs.existsSync(proof.lockPath(env, 'qa+free@example.com')), false)
  fs.rmSync(env.XDG_CACHE_HOME, { recursive: true })
})

test('proof line names where it ran and flags a moved branch', () => {
  const fields = { backend: 'rc', device: 'iPhone 16', plans: 'free, paid', sha: 'abc1234', link: 'https://github.com/o/r/issues/1#issuecomment-2' }
  assert.strictEqual(proof.proofLine({ ...fields, head: 'abc1234def' }), '**Visual proof** (rc backend · iPhone 16 · plan: free, paid, commit `abc1234`): [screens on the issue](https://github.com/o/r/issues/1#issuecomment-2)')
  assert.match(proof.proofLine({ ...fields, head: 'fff9999' }), /out of date\*\*: captured at `abc1234`, the branch is now at `fff9999`/)
  assert.throws(() => proof.proofLine({ ...fields, sha: 'HEAD', head: 'abc1234' }), /commit SHAs/)
})

test('publish-github commits the files to the pr-proof branch only', () => {
  const dir = tmp()
  const run = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  const remote = path.join(dir, 'remote.git')
  const work = path.join(dir, 'work')
  run(dir, 'init', '-q', '--bare', remote)
  run(dir, 'init', '-q', work)
  run(work, 'config', 'user.email', 't@example.com')
  run(work, 'config', 'user.name', 'T')
  run(work, 'config', 'commit.gpgsign', 'false')
  run(work, 'remote', 'add', 'origin', remote)
  run(work, 'config', 'url.' + remote + '.insteadOf', 'https://github.com/acme/app.git')
  run(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git')
  run(work, 'commit', '-q', '--allow-empty', '-m', 'init')
  const head = run(work, 'rev-parse', 'HEAD').stdout.trim()

  const shot = path.join(dir, 'after-login.png')
  fs.writeFileSync(shot, 'png')
  const first = proof.publishGithub(work, { issue: '378', sha: head, files: [shot], sign: false })
  assert.match(first[0].url, new RegExp('^https://github.com/acme/app/blob/[0-9a-f]{40}/issue-378/' + head.slice(0, 7) + '/after-login.png\\?raw=true$'))

  const gif = path.join(dir, 'flow.gif')
  fs.writeFileSync(gif, 'gif')
  proof.publishGithub(work, { issue: '379', sha: head, files: [gif], sign: false })
  const files = run(remote, 'ls-tree', '-r', '--name-only', 'pr-proof').stdout.trim().split('\n')
  assert.deepStrictEqual(files, ['issue-378/' + head.slice(0, 7) + '/after-login.png', 'issue-379/' + head.slice(0, 7) + '/flow.gif'])
  assert.strictEqual(run(work, 'rev-parse', 'HEAD').stdout.trim(), head)
  assert.strictEqual(run(work, 'status', '--porcelain').stdout, '')

  const bad = path.join(dir, 'a b.png')
  fs.writeFileSync(bad, 'x')
  assert.throws(() => proof.publishGithub(work, { issue: '378', sha: head, files: [bad], sign: false }), /is not a .png/)
  assert.throws(() => proof.publishGithub(work, { issue: '37 8', sha: head, files: [shot], sign: false }), /issue number/)
  fs.rmSync(dir, { recursive: true })
})

test('publish-jira uploads to the attachments API with the no-check header', async () => {
  const dir = tmp()
  const shot = path.join(dir, 'after.png')
  fs.writeFileSync(shot, 'png')
  const env = { JIRA_URL: 'https://acme.atlassian.net', JIRA_EMAIL: 'a@example.com', JIRA_API_TOKEN: 't' }
  let seen
  const fetchImpl = async (url, init) => {
    seen = { url, init }
    return { ok: true, json: async () => [{ id: '10001', filename: 'after.png' }] }
  }
  const out = await proof.publishJira(env, { key: 'DEV-12', files: [shot], fetchImpl })
  assert.strictEqual(seen.url, 'https://acme.atlassian.net/rest/api/3/issue/DEV-12/attachments')
  assert.strictEqual(seen.init.headers['X-Atlassian-Token'], 'no-check')
  assert.deepStrictEqual(out, [{ file: 'after.png', id: '10001', url: 'https://acme.atlassian.net/rest/api/3/attachment/content/10001' }])

  await assert.rejects(proof.publishJira(env, { key: 'dev-12; rm', files: [shot], fetchImpl }), /Jira key/)
  await assert.rejects(proof.publishJira({ ...env, JIRA_URL: 'http://x' }, { key: 'DEV-12', files: [shot], fetchImpl }), /https URL/)
  await assert.rejects(proof.publishJira(env, { key: 'DEV-12', files: [shot], fetchImpl: async () => ({ ok: false, status: 403 }) }), /HTTP 403/)
  fs.rmSync(dir, { recursive: true })
})

test('shrink scales and compresses PNGs with fixed arguments', () => {
  const dir = tmp()
  const shot = path.join(dir, 's.png')
  fs.writeFileSync(shot, 'png')
  const calls = []
  proof.shrink([shot], { has: () => true, run: (bin, args) => calls.push([bin, args]) })
  assert.deepStrictEqual(calls.map(c => c[0]), ['sips', 'pngquant'])
  assert.deepStrictEqual(calls[0][1], ['--resampleWidth', '390', shot, '--out', shot])
  assert.throws(() => proof.shrink([path.join(dir, 'x.jpg')]), /not a PNG/)
  fs.rmSync(dir, { recursive: true })
})

test('the CLI prints JSON and exits 1 with a message on bad input', () => {
  const script = path.join(__dirname, '..', 'skills', 'work-issue', 'scripts', 'proof.js')
  const ok = spawnSync('node', [script, 'account', 'free'], { encoding: 'utf8', env: { ...process.env, ...ENV } })
  assert.strictEqual(ok.status, 0)
  assert.deepStrictEqual(JSON.parse(ok.stdout), { email: 'qa+free@example.com' })

  const bad = spawnSync('node', [script, 'rewrite', 'javascript:alert(1)'], { encoding: 'utf8', env: { ...process.env, PROOF_LINK_REWRITE: '' } })
  assert.strictEqual(bad.status, 1)
  assert.match(bad.stderr, /^proof: /)
})

const INNODEM = {
  PROOF_BACKEND: 'beta',
  PROOF_LOGIN: 'password',
  PROOF_PROFILES: 'clinic,etna-ms',
  PROOF_IOS_DEVICE: 'iPad Pro 13-inch (M5)',
  PROOF_IOS_SCHEME_CLINIC: 'ETNA_UPN_Beta',
  PROOF_ACCOUNTS_CLINIC: 'clinician=qa+clinic@example.com',
  PROOF_PASSWORD_CLINICIAN_CLINIC: 'op://QA/clinic/password',
  PROOF_IOS_SCHEME_ETNA_MS: 'ETNA_MS',
  PROOF_ACCOUNTS_ETNA_MS: 'clinician=qa+ms@example.com',
}

test('profiles give one app its own scheme, accounts and secrets', () => {
  const all = proof.config(INNODEM)
  assert.deepStrictEqual(all.profiles.map(p => [p.profile, p.platforms.ios.scheme, p.enabled]), [['clinic', 'ETNA_UPN_Beta', true], ['etna-ms', 'ETNA_MS', false]])
  assert.deepStrictEqual(all.profiles[1].missing, ['PROOF_PASSWORD_CLINICIAN'])
  assert.strictEqual(all.enabled, true)
  assert.strictEqual(proof.account(proof.scoped(INNODEM, 'etna-ms'), 'clinician'), 'qa+ms@example.com')
  assert.strictEqual(proof.scoped(INNODEM, 'clinic').PROOF_IOS_DEVICE, 'iPad Pro 13-inch (M5)')
  assert.throws(() => proof.scoped(INNODEM, undefined), /pass --profile/)
  assert.throws(() => proof.scoped(INNODEM, 'pigio'), /not in PROOF_PROFILES/)
})

test('password and TOTP logins require a 1Password reference per account', () => {
  const env = { PROOF_BACKEND: 'local-dev', PROOF_LOGIN: 'password+totp', PROOF_WEB_URL: 'http://demo.lvh.me:3000', PROOF_ACCOUNTS: 'user=qa@example.com', PROOF_PASSWORD_USER: 'op://QA/compliance-user/password' }
  assert.deepStrictEqual(proof.config(env).missing, ['PROOF_TOTP_USER'])
  assert.throws(() => proof.config({ ...env, PROOF_LOGIN: 'sms' }), /PROOF_LOGIN must be one of/)

  const calls = []
  const run = (bin, args) => { calls.push([bin, args]); return { status: 0, stdout: '123456' } }
  const full = { ...env, PROOF_TOTP_USER: 'op://QA/compliance-user/one-time password' }
  assert.strictEqual(proof.secret(full, 'user', 'otp', { run }), '123456')
  assert.deepStrictEqual(calls[0], ['op', ['read', '--no-newline', 'op://QA/compliance-user/one-time password?attribute=otp']])
  proof.secret(full, 'user', 'password', { run })
  assert.deepStrictEqual(calls[1][1][2], 'op://QA/compliance-user/password')

  assert.throws(() => proof.secret({ PROOF_PASSWORD_USER: 'hunter2' }, 'user', 'password', { run }), /op:\/\/ reference/)
  assert.throws(() => proof.secret({ PROOF_PASSWORD_USER: 'op://x/y;rm -rf ~' }, 'user', 'password', { run }), /op:\/\/ reference/)
  assert.throws(() => proof.secret(full, 'user', 'password', { run: () => ({ status: 1, stdout: '' }) }), /1Password unlocked/)
})

test('never runs against production', () => {
  const env = { PROOF_BACKEND: 'local-dev', PROOF_WEB_URL: 'https://acme.compliance.cloudofficer.ca', PROOF_ACCOUNTS: 'user=qa@example.com', PROOF_FORBIDDEN_HOSTS: 'compliance.cloudofficer.ca' }
  assert.deepStrictEqual(proof.config(env).refused, ['PROOF_WEB_URL is on a host in PROOF_FORBIDDEN_HOSTS'])
  assert.strictEqual(proof.config(env).enabled, false)
  assert.deepStrictEqual(proof.config({ ...env, PROOF_WEB_URL: 'http://demo.lvh.me:3000', PROOF_BACKEND: 'Production' }).refused, ['PROOF_BACKEND is production'])
  assert.throws(() => proof.rewrite(env, 'https://acme.compliance.cloudofficer.ca/login'), /PROOF_FORBIDDEN_HOSTS/)
  assert.strictEqual(proof.forbidden(env, 'https://notcompliance.cloudofficer.ca'), false)
})

test('a platform rewrite applies to that platform only', () => {
  const env = { PROOF_LINK_REWRITE_WEB: 'https://rc.example.com/=>http://localhost:3000/' }
  assert.strictEqual(proof.rewrite(env, 'https://rc.example.com/en/magic-link/sign-in?t=1', 'web'), 'http://localhost:3000/en/magic-link/sign-in?t=1')
  assert.strictEqual(proof.rewrite(env, 'https://rc.example.com/en/magic-link/sign-in?t=1', 'ios'), 'https://rc.example.com/en/magic-link/sign-in?t=1')
  assert.strictEqual(proof.rewrite({ ...env, PROOF_LINK_REWRITE: 'https://rc.example.com/=>app://' }, 'https://rc.example.com/x', 'android'), 'app://x')
  assert.throws(() => proof.rewrite(env, 'https://rc.example.com/x', 'tv'), /--platform/)
})

test('computes TOTP codes locally from the seed (RFC 6238 vectors)', () => {
  const sha1 = 'otpauth://totp/qa?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8'
  assert.strictEqual(proof.totp(sha1, 59000), '94287082')
  assert.strictEqual(proof.totp(sha1, 1111111109000), '07081804')
  const sha256 = 'otpauth://totp/qa?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA&digits=8&algorithm=SHA256'
  assert.strictEqual(proof.totp(sha256, 59000), '46119246')
  assert.match(proof.totp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 59000), /^\d{6}$/)
  assert.throws(() => proof.totp('not base32!', 0), /base32/)
  assert.throws(() => proof.totp('otpauth://totp/qa?secret=GEZA&digits=12', 0), /unsupported/)
})

test('reads the TOTP seed, not the current code, and collects every reference', () => {
  assert.strictEqual(proof.seedRef('op://QA/u/one-time password?attribute=otp'), 'op://QA/u/one-time password')
  assert.strictEqual(proof.seedRef('op://QA/u/password'), 'op://QA/u/password')
  assert.deepStrictEqual(proof.secretRefs({ ...INNODEM, PROOF_TOTP_CLINICIAN_CLINIC: 'op://QA/clinic/one-time password?attribute=otp', PROOF_PASSWORD_BAD: 'hunter2' }), ['op://QA/clinic/password', 'op://QA/clinic/one-time password'])
  assert.throws(() => proof.secret({ PROOF_PASSWORD_USER: 'op://QA/{{x}}/password' }, 'user', 'password'), /op:\/\/ reference/)
})

test('resolves every reference in a single op inject call', () => {
  const calls = []
  const run = (bin, args, options) => {
    calls.push([bin, args])
    return { status: 0, stdout: options.input.replace(/\{\{ op:\/\/QA\/(\w+)\/[^}]+ \}\}/g, (_, item) => 'value-' + item + '\nline2') }
  }
  const values = proof.injectAll(['op://QA/a/password', 'op://QA/b/one-time password'], { run })
  assert.deepStrictEqual(calls, [['op', ['inject']]])
  assert.deepStrictEqual([...values.values()], ['value-a\nline2', 'value-b\nline2'])
  assert.throws(() => proof.injectAll(['op://QA/a/password'], { run: () => ({ status: 1, stdout: '' }) }), /did not unlock/)
})

test('decides when to use the session broker', () => {
  assert.strictEqual(proof.brokerOn({ CLAUDE_PID: '98189' }), true)
  assert.strictEqual(proof.brokerOn({ CLAUDE_PID: '98189', PROOF_BROKER: 'off' }), false)
  assert.strictEqual(proof.brokerOn({}), false)
  assert.strictEqual(proof.brokerOn({ CLAUDE_PID: '1; rm -rf ~' }), false)
})

async function withBroker(run, body) {
  const home = tmp()
  const env = {
    HOME: home,
    XDG_CACHE_HOME: path.join(home, 'c'),
    CLAUDE_PID: String(process.pid),
    PROOF_BACKEND: 'local-dev',
    PROOF_LOGIN: 'password+totp',
    PROOF_WEB_URL: 'http://demo.lvh.me:3000',
    PROOF_ACCOUNTS: 'admin=qa@example.com',
    PROOF_PASSWORD_ADMIN: 'op://QA/admin/password',
    PROOF_TOTP_ADMIN: 'op://QA/admin/one-time password',
  }
  let broker = null
  const start = () => proof.serveBroker(env, { run, exit: () => {} }).then(b => { broker = b })
  try {
    await body(env, start)
  } finally {
    broker?.stop(0)
    fs.rmSync(home, { recursive: true, force: true })
  }
  return broker
}

test('the broker asks 1Password once per session for every login, retry and code', async () => {
  let prompts = 0
  const seed = 'otpauth://totp/qa?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const run = (bin, args, options) => {
    prompts++
    return { status: 0, stdout: options.input.replace('{{ op://QA/admin/password }}', 's3cret').replace('{{ op://QA/admin/one-time password }}', seed) }
  }
  let starts = 0
  await withBroker(run, async (env, start) => {
    const begin = () => { starts++; return start() }
    for (let i = 0; i < 4; i++) assert.strictEqual(await proof.brokered(env, env, 'admin', 'password', { start: begin }), 's3cret')
    for (let i = 0; i < 3; i++) assert.match(await proof.brokered(env, env, 'admin', 'otp', { start: begin }), /^\d{6}$/)
    assert.strictEqual(prompts, 1)
    assert.strictEqual(starts, 1)
    const sock = proof.brokerSocket(env)
    assert.strictEqual(fs.statSync(sock).mode & 0o777, 0o600)
    assert.strictEqual(fs.statSync(path.dirname(sock)).mode & 0o777, 0o700)
    const onDisk = spawnSync('grep', ['-rl', 's3cret', env.HOME], { encoding: 'utf8' })
    assert.strictEqual(onDisk.stdout, '')
  })
})

test('a refused prompt is not asked again in the same session', async () => {
  let prompts = 0
  const run = () => { prompts++; return { status: 1, stdout: '' } }
  await withBroker(run, async (env, start) => {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(proof.brokered(env, env, 'admin', 'password', { start }), /asked once per Claude Code session/)
    }
    assert.strictEqual(prompts, 1)
  })
})

test('the broker serves only 1Password references and stops on request', async () => {
  const run = (bin, args, options) => ({ status: 0, stdout: options.input.replace(/\{\{ [^}]+ \}\}/g, 'v') })
  await withBroker(run, async (env, start) => {
    await start()
    const sock = proof.brokerSocket(env)
    assert.deepStrictEqual(await proof.ask(sock, { ref: '/etc/passwd' }, 5000), { error: 'not a PROOF_* reference of this session' })
    assert.deepStrictEqual(await proof.ask(sock, { ref: 'op://Private/bank/password' }, 5000), { error: 'not a PROOF_* reference of this session' })
    assert.deepStrictEqual(await proof.ask(sock, { ref: 'op://QA/admin/password' }, 5000), { value: 'v' })
    assert.deepStrictEqual(await proof.ask(sock, { stop: true }, 5000), { stopped: true })
    assert.strictEqual(fs.existsSync(sock), false)
  })
})
