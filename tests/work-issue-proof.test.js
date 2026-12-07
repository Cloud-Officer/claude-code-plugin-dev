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
