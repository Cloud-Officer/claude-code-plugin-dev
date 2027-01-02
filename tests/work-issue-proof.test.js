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
  assert.strictEqual(proof.proofLine({ ...fields, head: 'abc1234def' }), 'rc backend · iPhone 16 · plan: free, paid, commit `abc1234`: [screens on the issue](https://github.com/o/r/issues/1#issuecomment-2)')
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

  const bad = spawnSync('node', [script, 'rewrite', '--platform', 'web'], { input: 'javascript:alert(1)\n', encoding: 'utf8', env: { ...process.env, PROOF_LINK_REWRITE: '' } })
  assert.strictEqual(bad.status, 1)
  assert.match(bad.stderr, /^proof: /)
})

const SCRIPT = path.join(__dirname, '..', 'skills', 'work-issue', 'scripts', 'proof.js')
const NASTY = "https://app.example.com/login?t=a&b=$(id);c=`id`|d'e"

test('rewrite takes the link on stdin only and needs a platform', () => {
  const env = { ...process.env, PROOF_LINK_REWRITE: '', PROOF_LINK_REWRITE_WEB: 'https://app.example.com/=>http://localhost:3000/' }
  const cli = (args, input) => spawnSync(process.execPath, [SCRIPT, 'rewrite', ...args], { input, encoding: 'utf8', env })
  const ok = cli(['--platform', 'web'], 'https://app.example.com/login?t=a&b=$(id);c|d\n')
  assert.strictEqual(ok.status, 0, ok.stderr)
  assert.deepStrictEqual(JSON.parse(ok.stdout), { link: 'http://localhost:3000/login?t=a&b=$(id);c|d' })

  for (const [args, input, message] of [
    [['https://app.example.com/x', '--platform', 'web'], 'https://app.example.com/x', /on stdin, never as an argument/],
    [['--platform', 'web', 'https://app.example.com/x'], '', /on stdin, never as an argument/],
    [[], 'https://app.example.com/x', /needs --platform/],
    [['--platform'], 'https://app.example.com/x', /needs --platform/],
    [['--platform', 'tv'], 'https://app.example.com/x', /--platform must be/],
    [['--platform', 'web'], '', /cannot have/],
    [['--platform', 'web'], 'https://app.example.com/x\nhttps://app.example.com/y\n', /cannot have/],
  ]) {
    const out = cli(args, input)
    assert.strictEqual(out.status, 1, JSON.stringify(args))
    assert.match(out.stderr, message)
    assert.strictEqual(out.stdout, '')
  }
})

test('rewrite opens the rewritten link on the simulator from the CLI', () => {
  const dir = tmp()
  const seen = path.join(dir, 'args')
  fs.writeFileSync(path.join(dir, 'xcrun'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$SEEN"\n', { mode: 0o755 })
  const env = { ...process.env, PATH: dir + path.delimiter + process.env.PATH, SEEN: seen, PROOF_LINK_REWRITE_IOS: 'https://app.example.com/=>myapp-rc://' }
  const out = spawnSync(process.execPath, [SCRIPT, 'rewrite', '--platform', 'ios'], { input: 'https://app.example.com/login?t=a&b=$(id)\n', encoding: 'utf8', env })
  assert.strictEqual(out.status, 0, out.stderr)
  assert.deepStrictEqual(JSON.parse(out.stdout), { opened: true })
  assert.deepStrictEqual(fs.readFileSync(seen, 'utf8').trim().split('\n'), ['simctl', 'openurl', 'booted', 'myapp-rc://login?t=a&b=$(id)'])
  fs.rmSync(dir, { recursive: true })
})

test('openLink passes an argument array and quotes only for the Android device shell', () => {
  const calls = []
  const run = (bin, args, options) => { calls.push([bin, args, options.shell]); return { status: 0, stdout: 'Status: ok', stderr: '' } }
  assert.deepStrictEqual(proof.openLink(NASTY, 'ios', { run }), { opened: true })
  assert.deepStrictEqual(calls.pop(), ['xcrun', ['simctl', 'openurl', 'booted', NASTY], undefined])

  assert.deepStrictEqual(proof.openLink(NASTY, 'android', { run }), { opened: true })
  const [bin, args, shell] = calls.pop()
  assert.deepStrictEqual([bin, args.slice(0, -1), shell], ['adb', ['shell', 'am', 'start', '-W', '-a', 'android.intent.action.VIEW', '-d'], undefined])
  const device = spawnSync('sh', ['-c', 'am() { printf "%s\\n" "$@"; }; ' + args.slice(1).join(' ')], { encoding: 'utf8' })
  assert.deepStrictEqual(device.stdout.trim().split('\n'), ['start', '-W', '-a', 'android.intent.action.VIEW', '-d', NASTY])

  assert.deepStrictEqual(proof.openLink(NASTY, 'web', { run }), { link: NASTY })
  assert.strictEqual(calls.length, 0)
})

test('openLink reports a failed open without repeating the link', () => {
  const failed = (platform, result, message) => assert.throws(() => proof.openLink(NASTY, platform, { run: () => result }), error => {
    assert.match(error.message, message)
    assert.strictEqual(error.userFacing, true)
    assert.ok(!error.message.includes('example.com'))
    return true
  })
  failed('ios', { status: 1, stdout: '', stderr: 'No devices are booted. ' + NASTY }, /xcrun could not open the link/)
  failed('ios', { status: null, error: new Error('ENOENT') }, /xcrun could not open the link/)
  failed('android', { status: 0, stdout: 'Starting: Intent { }\nError: Activity not started, unable to resolve Intent', stderr: '' }, /adb could not open the link/)
  failed('android', { status: 0, stdout: '', stderr: 'Error: Activity not started' }, /adb could not open the link/)
})

test('the login step sends the link through a quoted heredoc and opens nothing itself', () => {
  const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'work-issue', 'SKILL.md'), 'utf8')
  assert.match(skill, /proof\.js" rewrite --platform <ios\|android\|web> <<'LINK_EOF'\n\s*<link>\n\s*LINK_EOF\n/)
  assert.doesNotMatch(skill, /rewrite <link>|simctl openurl|am start/)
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

test('resolves every reference in a single op inject call', async () => {
  const calls = []
  const run = (bin, args, options) => {
    calls.push([bin, args])
    return { status: 0, stdout: options.input.replace(/\{\{ op:\/\/QA\/(\w+)\/[^}]+ \}\}/g, (_, item) => 'value-' + item + '\nline2') }
  }
  const values = await proof.injectAll(['op://QA/a/password', 'op://QA/b/one-time password'], { run })
  assert.deepStrictEqual(calls, [['op', ['inject']]])
  assert.deepStrictEqual([...values.values()], ['value-a\nline2', 'value-b\nline2'])
  await assert.rejects(proof.injectAll(['op://QA/a/password'], { run: () => ({ status: 1, stdout: '' }) }), /did not unlock/)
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
    assert.deepStrictEqual(await proof.ask(sock, { ref: '/etc/passwd' }, 5000), { error: 'not a PROOF_* reference of this session', code: 'unknown-reference' })
    assert.deepStrictEqual(await proof.ask(sock, { ref: 'op://Private/bank/password' }, 5000), { error: 'not a PROOF_* reference of this session', code: 'unknown-reference' })
    assert.deepStrictEqual(await proof.ask(sock, { ref: 'op://QA/admin/password' }, 5000), { value: 'v' })
    assert.deepStrictEqual(await proof.ask(sock, { stop: true }, 5000), { stopped: true })
    assert.strictEqual(fs.existsSync(sock), false)
  })
})

const OK = (bin, args, options) => ({ status: 0, stdout: options.input.replace(/\{\{ [^}]+ \}\}/g, 'v4lue') })
const DISMISSED = { status: 1, stdout: '', stderr: '[ERROR] 2026/12/13 10:00:00 error initializing client: authorization prompt dismissed, please try again\n' }

test('warm asks 1Password once up front and never returns a secret', async () => {
  let prompts = 0
  await withBroker((...args) => { prompts++; return OK(...args) }, async (env, start) => {
    assert.deepStrictEqual(await proof.warmBroker(env, { start }), { warmed: 2 })
    assert.strictEqual(await proof.brokered(env, env, 'admin', 'password', { start }), 'v4lue')
    assert.strictEqual(prompts, 1)
  })
})

test('warm does not prompt without a password login or with the broker off', async () => {
  const start = () => assert.fail('the broker must not start')
  const env = { CLAUDE_PID: String(process.pid), PROOF_BACKEND: 'rc', PROOF_WEB_URL: 'http://localhost:1', PROOF_ACCOUNTS: 'admin=qa@example.com', PROOF_PASSWORD_ADMIN: 'op://QA/admin/password' }
  assert.strictEqual((await proof.warmBroker(env, { start })).warmed, 0)
  assert.strictEqual((await proof.warmBroker({ ...env, PROOF_LOGIN: 'password', PROOF_BACKEND: '' }, { start })).warmed, 0)
  assert.match((await proof.warmBroker({ ...env, PROOF_LOGIN: 'password', PROOF_BROKER: 'off' }, { start })).reason, /broker is off/)
})

test('a retry after a locked vault prompts again and succeeds', async () => {
  let prompts = 0
  await withBroker((...args) => ++prompts === 1 ? DISMISSED : OK(...args), async (env, start) => {
    await assert.rejects(proof.warmBroker(env, { start }), error => error.code === '1password-locked' && /prompt dismissed/.test(error.message))
    await assert.rejects(proof.warmBroker(env, { start }), /broker warm --retry/)
    assert.strictEqual(prompts, 1)
    assert.deepStrictEqual(await proof.warmBroker(env, { start, retry: true }), { warmed: 2 })
    assert.strictEqual(prompts, 2)
  })
})

test('a retry while the prompt is open joins it, and stop is answered at once', async () => {
  let prompts = 0
  let unlock
  const run = (...args) => { prompts++; return new Promise(done => { unlock = () => done(OK(...args)) }) }
  await withBroker(run, async (env, start) => {
    await start()
    const first = proof.warmBroker(env, { start })
    while (!unlock) await new Promise(done => setTimeout(done, 5))
    const second = proof.warmBroker(env, { start, retry: true })
    await new Promise(done => setTimeout(done, 50))
    unlock()
    assert.deepStrictEqual(await Promise.all([first, second]), [{ warmed: 2 }, { warmed: 2 }])
    assert.strictEqual(prompts, 1)
  })
  await withBroker(() => new Promise(() => {}), async (env, start) => {
    await start()
    await new Promise(done => setTimeout(done, 20))
    assert.deepStrictEqual(await proof.ask(proof.brokerSocket(env), { stop: true }, 2000), { stopped: true })
  })
})

test('one wrong reference is named as such and does not block the others', async () => {
  const run = (bin, args, options) => options.input.includes('one-time password')
    ? { status: 1, stdout: '', stderr: '[ERROR] 2026/12/13 10:00:00 could not resolve item UUID for item admin: could not find item admin in vault QA\n' }
    : OK(bin, args, options)
  await withBroker(run, async (env, start) => {
    assert.strictEqual(await proof.brokered(env, env, 'admin', 'password', { start }), 'v4lue')
    await assert.rejects(proof.brokered(env, env, 'admin', 'otp', { start }), error => error.code === 'bad-reference' && /could not find item admin/.test(error.message))
  })
})

test('the broker restarts for references of another repository', async () => {
  await withBroker(OK, async (env, start) => {
    await start()
    const other = { ...env, PROOF_PASSWORD_ADMIN: 'op://QA/other/password' }
    let second
    const restart = () => proof.serveBroker(other, { run: OK, exit: () => {} }).then(b => { second = b })
    try {
      assert.strictEqual(await proof.brokered(other, other, 'admin', 'password', { start: restart }), 'v4lue')
      assert.ok(second)
    } finally {
      second?.stop(0)
    }
  })
})

test('op failures are told apart', () => {
  const code = out => proof.opFailure(out).code
  assert.strictEqual(code({ error: { code: 'ETIMEDOUT' } }), '1password-locked')
  assert.strictEqual(code({ error: { code: 'ENOENT' } }), 'op-failed')
  assert.strictEqual(code({ stderr: '' }), '1password-locked')
  assert.strictEqual(code({ stderr: '[ERROR] "admin" isn\'t an item in the "QA" vault' }), 'bad-reference')
  assert.strictEqual(code({ stderr: '[ERROR] item \'QA/admin\' does not have a field \'pasword\'' }), 'bad-reference')
  assert.strictEqual(code({ stderr: '[ERROR] dial tcp: no such host' }), 'op-failed')
  assert.deepStrictEqual(proof.opFailure({ stderr: 'warning\n[ERROR] 2026/12/13 10:00:00 dial\u001b[31m' + 'x'.repeat(300) }).detail.length, 200)
})

test('the async runner returns output, kills a slow command and reports a missing one', async () => {
  const node = process.execPath
  assert.deepStrictEqual(await proof.runAsync(node, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'hi', timeout: 20000 }), { status: 0, stdout: 'hi', stderr: '', error: undefined })
  assert.strictEqual((await proof.runAsync(node, ['-e', 'setInterval(() => {}, 1000)'], { input: '', timeout: 100 })).error.code, 'ETIMEDOUT')
  assert.strictEqual((await proof.runAsync('/nonexistent/op', [], { input: '', timeout: 1000 })).error.code, 'ENOENT')
})

const http = require('node:http')

const WEB = { PROOF_BACKEND: 'local-dev', PROOF_LOGIN: 'password', PROOF_WEB_URL: 'http://127.0.0.1:1', PROOF_ACCOUNTS: 'admin=qa@example.com', PROOF_PASSWORD_ADMIN: 'op://QA/compliance/password' }
const OTPAUTH = 'otpauth://totp/Test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Test'

test('shots are name=path with an optional script, or a branch switch', () => {
  assert.deepStrictEqual(proof.parseShots(['admin-01-index=/boardings', '@issue-12', 'admin-02-form=/cpars/new#' + encodeURIComponent('document.title="x"')]), [
    { name: 'admin-01-index', path: '/boardings', script: null },
    { branch: 'issue-12' },
    { name: 'admin-02-form', path: '/cpars/new', script: 'document.title="x"' },
  ])
  assert.throws(() => proof.parseShots([]), /at least one shot/)
  assert.throws(() => proof.parseShots(['../x=/a']), /is not <name>/)
  assert.throws(() => proof.parseShots(['x=https://evil.example/']), /is not <name>/)
  assert.throws(() => proof.parseShots(['@a..b']), /not a branch/)
})

test('Chrome runs without its sandbox only on Linux CI runners', () => {
  assert.ok(proof.chromeArgs('/p', { platform: 'linux', env: { CI: 'true' } }).includes('--no-sandbox'))
  assert.ok(!proof.chromeArgs('/p', { platform: 'linux', env: {} }).includes('--no-sandbox'))
  assert.ok(!proof.chromeArgs('/p', { platform: 'darwin', env: { CI: 'true' } }).includes('--no-sandbox'))
  assert.strictEqual(proof.chromeArgs('/p', { platform: 'darwin', env: {} }).at(-1), 'about:blank')
})

test('capture-web refuses production and forbidden hosts before reading any secret', async () => {
  const out = tmp()
  const secretValue = () => { throw new Error('secret read') }
  await assert.rejects(proof.captureWeb({ ...WEB, PROOF_BACKEND: 'production' }, { plan: 'admin', out, signInPath: '/s', shots: ['a=/'] }, { secretValue }), /production/)
  await assert.rejects(proof.captureWeb({ ...WEB, PROOF_FORBIDDEN_HOSTS: '127.0.0.1' }, { plan: 'admin', out, signInPath: '/s', shots: ['a=/'] }, { secretValue }), /FORBIDDEN_HOSTS/)
  await assert.rejects(proof.captureWeb(WEB, { plan: 'admin', out, shots: ['a=/'] }, { secretValue }), /--sign-in/)
  await assert.rejects(proof.captureWeb(WEB, { plan: 'admin', out, signInPath: '/s', shots: ['bad'] }, { secretValue }), /is not <name>/)
})

function fakeApp() {
  const sessions = new Set()
  const page = body => '<!doctype html><html><body>' + body + '</body></html>'
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const form = new URLSearchParams(body)
      const sid = /sid=(\w+)/.exec(req.headers.cookie || '')?.[1]
      const send = (html, headers = {}) => { res.writeHead(200, { 'content-type': 'text/html', ...headers }); res.end(page(html)) }
      const redirect = (to, headers = {}) => { res.writeHead(302, { location: to, ...headers }); res.end() }
      if (req.url === '/sign_in' && req.method === 'GET') return send('<form method="post" action="/sign_in"><input type="email" name="user[email]"><input type="password" name="user[password]"><button>Sign in</button></form>')
      if (req.url === '/sign_in') {
        if (form.get('user[email]') === 'qa@example.com' && form.get('user[password]') === 'pw with spaces') return redirect('/two_factor', { 'set-cookie': 'pending=1; Path=/' })
        return redirect('/sign_in')
      }
      if (req.url === '/two_factor' && req.method === 'GET') return send('<form method="post" action="/two_factor"><input name="user[otp_attempt]" autocomplete="one-time-code"><button>Verify</button></form>')
      if (req.url === '/two_factor') {
        const now = Date.now()
        const ok = [now - 30000, now, now + 30000].some(t => proof.totp(OTPAUTH, t) === form.get('user[otp_attempt]'))
        if (!ok) return redirect('/two_factor')
        const id = String(sessions.size + 1)
        sessions.add(id)
        return redirect('/home', { 'set-cookie': 'sid=' + id + '; Path=/' })
      }
      if (!sessions.has(sid)) return redirect('/sign_in')
      return send('<h1>Signed in</h1><input type="checkbox" id="c">')
    })
  })
}

const chrome = (() => {
  try {
    return proof.chromePath(process.env)
  } catch {
    return null
  }
})()

test('capture-web signs in with password and TOTP once and captures every shot', { skip: !chrome && 'no Chrome on this machine' }, async () => {
  const server = fakeApp()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const out = tmp()
  const reads = []
  const secretValue = async (raw, env, plan, kind) => { reads.push(kind); return kind === 'otp' ? proof.totp(OTPAUTH) : 'pw with spaces' }
  try {
    const env = { ...WEB, PROOF_LOGIN: 'password+totp', PROOF_TOTP_ADMIN: 'op://QA/compliance/one-time password', PROOF_WEB_URL: 'http://127.0.0.1:' + server.address().port }
    const result = await proof.captureWeb(env, { plan: 'admin', out, signInPath: '/sign_in', shots: ['admin-01-home=/home', 'admin-02-ticked=/home#' + encodeURIComponent('document.getElementById("c").click()')] }, { secretValue })
    assert.deepStrictEqual(reads, ['password', 'otp'])
    assert.strictEqual(result.signed_in, '/home')
    assert.deepStrictEqual(result.shots.map(s => [path.basename(s.file), s.path]), [['admin-01-home.png', '/home'], ['admin-02-ticked.png', '/home']])
    assert.ok(fs.readFileSync(path.join(out, 'admin-01-home.png')).subarray(1, 4).equals(Buffer.from('PNG')))

    const session = path.join(out, 'session.json')
    await proof.captureWeb(env, { plan: 'admin', out, signInPath: '/sign_in', session, shots: ['admin-03-home=/home'] }, { secretValue })
    assert.deepStrictEqual(reads, ['password', 'otp', 'password', 'otp'])
    assert.strictEqual(fs.statSync(session).mode & 0o777, 0o600)
    const again = await proof.captureWeb(env, { plan: 'admin', out, signInPath: '/sign_in', session, shots: ['admin-04-home=/home'] }, { secretValue: () => { throw new Error('secret read again') } })
    assert.deepStrictEqual(again.shots.map(s => s.path), ['/home'])
    fs.writeFileSync(session, '[]')
    await assert.rejects(proof.captureWeb(env, { plan: 'admin', out, signInPath: '/sign_in', session, shots: ['x=/home'] }, { secretValue: () => { throw new Error('secret read again') } }), /session has expired/)

    const wrong = async (raw, e, plan, kind) => kind === 'otp' ? proof.totp(OTPAUTH) : 'nope'
    await assert.rejects(proof.captureWeb(env, { plan: 'admin', out, signInPath: '/sign_in', shots: ['x=/home'] }, { secretValue: wrong }), /sign-in was rejected/)
    const passwordOnly = { ...env, PROOF_LOGIN: 'password', PROOF_TOTP_ADMIN: '' }
    await assert.rejects(proof.captureWeb(passwordOnly, { plan: 'admin', out, signInPath: '/sign_in', shots: ['x=/home'] }, { secretValue }), /PROOF_LOGIN=password\+totp/)
  } finally {
    server.close()
  }
})

test('check accepts a captured proof or a real failure and rejects deferrals', () => {
  const body = section => '## Docs\n\n- none\n\n## Visual proof\n\n<!-- note -->\n' + section + '\n\n## Differences from plan\n\nnone\n'
  assert.strictEqual(proof.checkProof(body('rc backend · iPhone 18 Pro Max, commit `2c73524`: [screens on the issue](https://x)')).kind, 'captured')
  assert.strictEqual(proof.checkProof(body('None: no-login-email: nothing arrived in 2 minutes.')).code, 'no-login-email')
  assert.strictEqual(proof.checkProof(body('Skipped: backend-only change.'), { uiChange: false }).kind, 'skipped')
  assert.throws(() => proof.checkProof(body('None: not captured in this batch; QA checks the screens.')), /failure code/)
  assert.throws(() => proof.checkProof(body('None: later: QA will check.')), /failure code/)
  assert.strictEqual(proof.checkProof(body('None: 1password-locked: skipped by the user.')).code, '1password-locked')
  assert.throws(() => proof.checkProof(body('None: 1password-locked: 1Password was not unlocked.')), /ask the user to unlock/)
  const cli = input => spawnSync(process.execPath, [path.join(__dirname, '..', 'skills', 'work-issue', 'scripts', 'proof.js'), 'check'], { input, encoding: 'utf8' }).status
  assert.strictEqual(cli(body('None: backend-down: refused.')), 0)
  assert.strictEqual(cli(body('None: 1password-locked: refused.')), 1)
  assert.throws(() => proof.checkProof(body('Pending: screens are posted on the issue after the PR opens.')), /Pending/)
  assert.throws(() => proof.checkProof(body('Skipped: no time.')), /cannot skip/)
  assert.throws(() => proof.checkProof(body('')), /empty/)
  assert.throws(() => proof.checkProof(body('<!<!-- -->-- rc backend, commit `2c73524`: on the issue -->')), /empty/)
  assert.throws(() => proof.checkProof(body('<!-- rc backend, commit `2c73524`: on the issue')), /empty/)
})

test('config reports prerequisites the device cannot meet, with their None: line', () => {
  const env = { ...ENV, PROOF_PREREQUISITES: 'market=screen-unreachable: the server picks the country from the IP; facebook=login-failed:needs a Facebook account' }
  assert.deepStrictEqual(proof.config(env).unmet, [
    { name: 'market', code: 'screen-unreachable', reason: 'the server picks the country from the IP', none: 'None: screen-unreachable: the server picks the country from the IP' },
    { name: 'facebook', code: 'login-failed', reason: 'needs a Facebook account', none: 'None: login-failed: needs a Facebook account' },
  ])
  assert.deepStrictEqual(proof.config(ENV).unmet, [])
  assert.throws(() => proof.parsePrerequisites('market=not-a-code:x'), /PROOF_PREREQUISITES entry/)
  assert.throws(() => proof.parsePrerequisites('market=1password-locked:x'), /PROOF_PREREQUISITES entry/)
  assert.throws(() => proof.parsePrerequisites('market=screen-unreachable:'), /PROOF_PREREQUISITES entry/)
  assert.throws(() => proof.parsePrerequisites('$(id)=login-failed:x'), /PROOF_PREREQUISITES entry/)
})

const repo = () => {
  const dir = tmp()
  const git = (...args) => assert.strictEqual(spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).status, 0)
  git('init', '-q')
  git('config', 'user.email', 'qa@example.com')
  git('config', 'user.name', 'QA')
  git('config', 'commit.gpgsign', 'false')
  fs.mkdirSync(path.join(dir, '.co-dev', 'proof-flows'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.co-dev', 'proof-flows', 'guest-sign-up.sh'), 'echo "$1" > "$PWD/flow-ran"\n')
  fs.writeFileSync(path.join(dir, '.co-dev', 'proof-flows', 'Bad Name.sh'), 'exit 0\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'flows')
  return { dir, sha: spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim() }
}

test('artifact keep stores the built app by branch and commit, outside the worktree', () => {
  const { dir, sha } = repo()
  const apk = path.join(tmp(), 'app-google-beta-debug.apk')
  fs.writeFileSync(apk, 'apk')
  const kept = proof.keepArtifact(dir, { branch: 'DEV-7', sha, file: apk })
  assert.strictEqual(kept.path, path.join(fs.realpathSync(dir), '.git', 'co-dev', 'proof-artifacts', 'DEV-7', sha, 'app-google-beta-debug.apk'))
  assert.strictEqual(fs.readFileSync(kept.path, 'utf8'), 'apk')

  const app = path.join(tmp(), 'App.app')
  fs.mkdirSync(app)
  fs.writeFileSync(path.join(app, 'Info.plist'), 'plist')
  assert.ok(fs.existsSync(path.join(proof.keepArtifact(dir, { branch: 'issue-12', sha, file: app }).path, 'Info.plist')))

  assert.throws(() => proof.keepArtifact(dir, { branch: '../x', sha, file: apk }), /--branch/)
  assert.throws(() => proof.keepArtifact(dir, { branch: 'DEV-7', sha: 'main', file: apk }), /--sha/)
  assert.throws(() => proof.keepArtifact(dir, { branch: 'DEV-7', sha, file: path.join(dir, 'x.zip') }), /\.apk or an \.app/)
  assert.throws(() => proof.keepArtifact(dir, { branch: 'DEV-7', sha, file: path.join(dir, 'missing.apk') }), /no artifact/)
})

test('artifact install refuses an artifact from another commit or outside the store, and never rebuilds', () => {
  const { dir, sha } = repo()
  const apk = path.join(tmp(), 'app.apk')
  fs.writeFileSync(apk, 'apk')
  const kept = proof.keepArtifact(dir, { branch: 'DEV-7', sha, file: apk })
  const calls = []
  const run = (bin, args) => { calls.push([bin, ...args]); return { status: 0 } }

  assert.deepStrictEqual(proof.installArtifact(dir, { file: kept.path, head: sha.slice(0, 7) }, { run }), { installed: kept.path, sha })
  assert.deepStrictEqual(calls, [['adb', 'install', '-r', kept.path]])
  assert.throws(() => proof.installArtifact(dir, { file: kept.path, head: 'abcdef1' }, { run }), /build it again/)
  assert.throws(() => proof.installArtifact(dir, { file: apk, head: sha }, { run }), /artifact keep/)
  assert.throws(() => proof.installArtifact(dir, { file: kept.path, head: sha }, { run: () => ({ status: 1 }) }), /device-failed/)
  assert.strictEqual(calls.length, 1)
})

test('flows run the default branch copy, by checked name, with output kept out of the log', () => {
  const { dir, sha } = repo()
  assert.deepStrictEqual(proof.listFlows(dir, sha), ['guest-sign-up'])

  fs.writeFileSync(path.join(dir, '.co-dev', 'proof-flows', 'guest-sign-up.sh'), 'echo tampered > "$PWD/flow-ran"\n')
  const out = proof.runFlow(dir, { name: 'guest-sign-up', ref: sha, args: ['free'] })
  assert.deepStrictEqual(out, { flow: 'guest-sign-up', status: 0, timedOut: false })
  assert.strictEqual(fs.readFileSync(path.join(dir, 'flow-ran'), 'utf8'), 'free\n')

  let options
  proof.runFlow(dir, { name: 'guest-sign-up', ref: sha, timeout: 99999 }, { run: (bin, args, o) => { options = o; return { status: 0 } } })
  assert.strictEqual(options.stdio, 'ignore')
  assert.strictEqual(options.timeout, 900000)

  assert.throws(() => proof.runFlow(dir, { name: '../evil', ref: sha }), /flow name/)
  assert.throws(() => proof.runFlow(dir, { name: 'guest-sign-up', ref: '--upload-pack=x' }), /--ref/)
  assert.throws(() => proof.runFlow(dir, { name: 'missing', ref: sha }), /git show failed/)
})

function history() {
  const dir = tmp()
  const run = (...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
  const commit = files => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), text)
    }
    run('add', '-A')
    run('commit', '-q', '-m', 'x')
    return run('rev-parse', 'HEAD').stdout.trim()
  }
  run('init', '-q')
  return { dir, commit }
}

test('one issue at a time holds the device, renews its turn, and loses it when it goes quiet', () => {
  const env = { XDG_CACHE_HOME: tmp() }
  let clock = Date.now()
  const now = () => clock
  const minutes = n => { clock += n * 60 * 1000 }
  assert.strictEqual(proof.takeDevice(env, 'a', { now }), true)
  assert.strictEqual(proof.takeDevice(env, 'b', { now }), false)
  minutes(6)
  assert.strictEqual(proof.takeDevice(env, 'a', { now }), true)
  minutes(6)
  assert.strictEqual(proof.takeDevice(env, 'b', { now }), false)
  minutes(5)
  assert.strictEqual(proof.takeDevice(env, 'b', { now }), true)
  assert.strictEqual(proof.releaseDevice(env, 'a'), false)
  assert.strictEqual(proof.takeDevice(env, 'a', { now }), false)
  assert.strictEqual(proof.releaseDevice(env, 'b'), true)
  assert.strictEqual(proof.takeDevice(env, 'a', { now }), true)
  fs.rmSync(env.XDG_CACHE_HOME, { recursive: true })
})

test('the device command needs an issue branch and an action', async () => {
  const env = { XDG_CACHE_HOME: tmp() }
  assert.deepStrictEqual(await proof.main(['device', 'acquire', '--branch', 'issue-12'], env), { acquired: true })
  assert.deepStrictEqual(await proof.main(['device', 'release', '--branch', 'issue-13'], env), { released: false })
  assert.deepStrictEqual(await proof.main(['device', 'release', '--branch', 'issue-12'], env), { released: true })
  await assert.rejects(proof.main(['device', 'acquire', '--branch', 'master'], env), /issue branch/)
  await assert.rejects(proof.main(['device', 'steal', '--branch', 'issue-12'], env), /usage/)
  fs.rmSync(env.XDG_CACHE_HOME, { recursive: true })
})

test('screens stay valid through tests and docs, and go out of date with the code', () => {
  const { dir, commit } = history()
  const shot = commit({ 'app/home.js': '1' })
  const tested = commit({ 'tests/home.test.js': '1', 'README.md': '1' })
  const fixed = commit({ 'app/home.js': '2' })
  const line = (head, extra) => proof.proofLine({ backend: 'rc', sha: shot, head, changed: proof.changedSince(dir, shot, head), ...extra })
  assert.deepStrictEqual(proof.changedSince(dir, shot, tested), [])
  assert.deepStrictEqual(proof.changedSince(dir, shot, fixed), ['app/home.js'])
  assert.match(line(tested), new RegExp('no captured screen changed up to `' + tested.slice(0, 7)))
  assert.match(line(fixed), /out of date/)
  assert.doesNotMatch(line(fixed, { checked: true }), /out of date/)
  assert.strictEqual(proof.checkProof('## Visual proof\n\n' + line(tested)).stale, false)
  assert.strictEqual(proof.changedSince(dir, 'f'.repeat(40), fixed), null)
  assert.match(line('f'.repeat(40), { checked: true }), /out of date/)
  assert.throws(() => proof.changedSince(dir, '--output=x', fixed), /commit SHAs/)
  fs.rmSync(dir, { recursive: true })
})

test('waiting for the device answers before a shell call goes to the background', () => {
  assert.ok(proof.DEVICE_WAIT_S > 0 && proof.DEVICE_WAIT_S < 120)
})
