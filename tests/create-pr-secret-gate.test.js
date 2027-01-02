'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const gate = require('../skills/create-pr/scripts/secret-gate.js')

const SCRIPT = path.join(__dirname, '..', 'skills', 'create-pr', 'scripts', 'secret-gate.js')
const ROOT = path.join(__dirname, '..')

const AWS_KEY = ['AKIA', 'Z7QX4M2KD9WPL3TB'].join('')
const GITHUB_TOKEN = ['ghp', '_', 'a'.repeat(12), 'B7c9D2e4F6g8H0j1K3m5N7p9'].join('')
const SLACK_TOKEN = ['xoxb', '-', '123456789012-abcdefghijKLMN'].join('')
const STRIPE_KEY = ['sk', '_live_', 'Q4w8E2r6T0y3U7i1'].join('')
const KEY_HEADER = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-gate-'))
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  git('init', '-q')
  git('config', 'user.email', 't@example.com')
  git('config', 'user.name', 'T')
  git('config', 'commit.gpgsign', 'false')
  git('commit', '-q', '--allow-empty', '-m', 'init')
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  const commit = message => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
  }
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' })
  return { dir, git, write, commit, cli }
}

function staged(files) {
  const r = repo()
  for (const [file, text] of Object.entries(files)) r.write(file, text)
  r.git('add', '-A', '--force')
  return { r, out: gate.scan(r.dir) }
}

test('a staged .env is blocked and the CLI exits 1', () => {
  const r = repo()
  r.write('.env', 'API_URL=https://example.com\n')
  r.git('add', '-A')
  const run = r.cli('--staged')
  assert.equal(run.status, 1)
  assert.deepEqual(JSON.parse(run.stdout).files, [{ file: '.env', reason: 'env-file' }])
})

test('.env.example, .env.sample and .env.template are allowed', () => {
  const { out } = staged({ '.env.example': 'A=1\n', '.env.sample': 'A=1\n', 'config/.env.template': 'A=1\n' })
  assert.deepEqual(out, { clean: true, files: [], secrets: [] })
})

test('a staged .envrc is neither blocked nor reported, even with a key in it', () => {
  const { out } = staged({ '.envrc': 'export GITHUB_TOKEN=' + GITHUB_TOKEN + '\nexport AWS_KEY=' + AWS_KEY + '\n' })
  assert.deepEqual(out, { clean: true, files: [], secrets: [] })
})

test('sensitive files are blocked by name', () => {
  const blocked = {
    'certs/server.pem': 'key-file',
    'tls.key': 'key-file',
    'apple.p12': 'key-file',
    'win.PFX': 'key-file',
    'android/release.jks': 'key-file',
    'debug.keystore': 'key-file',
    'home/.ssh/id_rsa': 'ssh-private-key',
    'id_ed25519': 'ssh-private-key',
    'infra/terraform.tfstate': 'terraform-state',
    'infra/terraform.tfstate.backup': 'terraform-state',
    'gcp/credentials.json': 'credentials-file',
    '.claude/settings.local.json': 'claude-local-settings',
    'app/.env.local': 'env-file',
    '.env.production': 'env-file',
  }
  const { out } = staged(Object.fromEntries(Object.keys(blocked).map(f => [f, 'x\n'])))
  assert.deepEqual(Object.fromEntries(out.files.map(f => [f.file, f.reason])), blocked)
  assert.equal(out.clean, false)
})

test('public keys and ordinary files are not blocked by name', () => {
  for (const file of ['id_rsa.pub', '.envrc', 'environment.ts', 'keys.json', '.claude/settings.json', 'docs/env.md', 'credentials.json.md']) {
    assert.equal(gate.sensitiveName(file), null, file)
  }
})

test('a staged deletion of .env is not blocked', () => {
  const r = repo()
  r.write('.env', 'A=1\n')
  r.commit('add env')
  r.git('rm', '-q', '--cached', '.env')
  assert.deepEqual(gate.scan(r.dir), { clean: true, files: [], secrets: [] })
})

test('an added AWS key line is reported redacted and the full value never printed', () => {
  const r = repo()
  r.write('src/config.py', 'region = "us-east-1"\nkey_id = "' + AWS_KEY + '"\n')
  r.git('add', '-A')
  const run = r.cli('--staged')
  assert.equal(run.status, 1)
  assert.ok(!run.stdout.includes(AWS_KEY))
  assert.ok(!run.stderr.includes(AWS_KEY))
  assert.deepEqual(JSON.parse(run.stdout).secrets, [{ file: 'src/config.py', line: 2, rule: 'aws-access-key', value: 'AKIA...L3TB' }])
})

test('a key on an unchanged line of a modified file is ignored', () => {
  const r = repo()
  r.write('src/config.py', 'key_id = "' + AWS_KEY + '"\nregion = "us-east-1"\n')
  r.commit('old key')
  r.write('src/config.py', 'key_id = "' + AWS_KEY + '"\nregion = "eu-west-1"\n')
  r.git('add', '-A')
  assert.deepEqual(gate.scan(r.dir), { clean: true, files: [], secrets: [] })
})

test('private key blocks and GitHub, Slack and Stripe tokens are reported', () => {
  const { out } = staged({
    'notes.txt': [KEY_HEADER, 'token: ' + GITHUB_TOKEN, 'slack = ' + SLACK_TOKEN, 'stripe(' + STRIPE_KEY + ')'].join('\n') + '\n',
  })
  assert.deepEqual(out.secrets.map(s => [s.line, s.rule]), [[1, 'private-key'], [2, 'github-token'], [3, 'slack-token'], [4, 'stripe-key']])
  const text = JSON.stringify(out)
  for (const secret of [GITHUB_TOKEN, SLACK_TOKEN, STRIPE_KEY]) assert.ok(!text.includes(secret))
})

test('a literal password assignment is reported, a read from the environment is not', () => {
  const { out } = staged({
    'app.py': [
      'password = os.environ["DB_PASSWORD"]',
      'secret = settings.secret',
      'db_password = "' + 'hunter2-hunter2' + '"',
      'client_secret: "{{ vault_secret }}"',
      'PASSWORD = "${DB_PASSWORD}"',
      '"password": "",',
      "log('secret-gate: ' + message + ' done')",
    ].join('\n') + '\n',
    'deploy/.env.example': 'DB_PASSWORD=supersecret99\nAPI_SECRET=$API_SECRET\n',
  })
  assert.deepEqual(out.secrets.map(s => [s.file, s.line, s.rule, s.value]), [
    ['app.py', 3, 'password-assignment', 'hunt...ter2'],
    ['deploy/.env.example', 1, 'password-assignment', 'supe...et99'],
  ])
})

test('redact keeps the first and last 4 characters and hides short values entirely', () => {
  assert.equal(gate.redact('abcdefghijklmnop'), 'abcd...mnop')
  assert.equal(gate.redact('abcdefghijk'), '...')
  assert.equal(gate.redact(''), '...')
})

test('a clean staged diff exits 0', () => {
  const r = repo()
  r.write('README.md', '# Hello\n')
  r.git('add', '-A')
  const run = r.cli('--staged')
  assert.equal(run.status, 0)
  assert.deepEqual(JSON.parse(run.stdout), { clean: true, files: [], secrets: [] })
})

test('an empty staged diff exits 0', () => {
  assert.equal(repo().cli('--staged').status, 0)
})

test('--range catches a secret and a file added in one commit and removed in a later one', () => {
  const r = repo()
  const base = r.git('rev-parse', 'HEAD').trim()
  r.write('src/a.js', 'const k = "' + AWS_KEY + '"\n')
  r.write('.env', 'A=1\n')
  r.commit('leak')
  const leak = r.git('rev-parse', 'HEAD').trim()
  r.write('src/a.js', 'const k = process.env.K\n')
  fs.rmSync(path.join(r.dir, '.env'))
  r.commit('remove leak')
  const run = r.cli('--range', base + '..HEAD')
  assert.equal(run.status, 1)
  const out = JSON.parse(run.stdout)
  assert.deepEqual(out.files, [{ file: '.env', reason: 'env-file' }])
  assert.deepEqual(out.secrets, [{ file: 'src/a.js', line: 1, rule: 'aws-access-key', value: 'AKIA...L3TB', commit: leak.slice(0, 12) }])
  assert.ok(!run.stdout.includes(AWS_KEY))
})

test('--range ignores commits already on the base', () => {
  const r = repo()
  r.write('src/a.js', 'const k = "' + AWS_KEY + '"\n')
  r.commit('old leak on base')
  const base = r.git('rev-parse', 'HEAD').trim()
  r.write('src/b.js', 'module.exports = 1\n')
  r.commit('clean work')
  assert.equal(r.cli('--range', base + '..HEAD').status, 0)
})

test('bad arguments and a failing git exit 2 without scanning', () => {
  const r = repo()
  for (const args of [[], ['--staged', '--range', 'a..b'], ['--range', 'a...b'], ['--range', '--output=x..HEAD'], ['--range', 'a;b..HEAD'], ['--range'], ['--bogus']]) {
    const run = r.cli(...args)
    assert.equal(run.status, 2, args.join(' '))
    assert.match(run.stderr, /^secret-gate: /)
  }
  assert.equal(r.cli('--range', 'nosuchref..HEAD').status, 2)
})

test('quoted file names with non-ASCII characters are reported under their real name', () => {
  const { out } = staged({ 'café/.env': 'A=1\n', 'café/app.js': 'k = "' + AWS_KEY + '"\n' })
  assert.deepEqual(out.files, [{ file: 'café/.env', reason: 'env-file' }])
  assert.equal(out.secrets[0].file, 'café/app.js')
  assert.equal(gate.scanPatch('diff --git a/x b/x\n+++ "b/caf\\303\\251 \\"q\\".js"\n@@ -0,0 +1 @@\n+k = "' + AWS_KEY + '"\n')[0].file, 'café "q".js')
})

test('create-pr runs the gate between staging and committing, and again before pushing', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'create-pr', 'SKILL.md'), 'utf8')
  const step3 = doc.slice(doc.indexOf('## Step 3'), doc.indexOf('## Step 4'))
  const step4 = doc.slice(doc.indexOf('## Step 4'), doc.indexOf('## Step 5'))
  const add = step3.indexOf('git add -A')
  const staged = step3.indexOf('"${CLAUDE_PLUGIN_ROOT}/skills/create-pr/scripts/secret-gate.js" --staged')
  const commit = step3.indexOf('git commit -F -')
  assert.ok(add >= 0 && staged > add && commit > staged, 'Step 3 must run the gate after git add -A and before git commit')
  const range = step4.indexOf('"${CLAUDE_PLUGIN_ROOT}/skills/create-pr/scripts/secret-gate.js" --range "origin/$DEFAULT_BRANCH..HEAD"')
  assert.ok(range >= 0 && range < step4.indexOf('git push -u origin'), 'Step 4 must run the gate before git push')
  for (const choice of ['Remove', 'Add to `.gitignore`', 'Proceed']) assert.ok(doc.includes('**' + choice), 'missing choice ' + choice)
  assert.match(doc, /never written into the commit/)
  const frontmatter = doc.split(/^---\s*$/m)[1]
  assert.match(frontmatter, /Bash\(\*\/skills\/create-pr\/scripts\/secret-gate\.js\*\)/)
  assert.match(frontmatter, /AskUserQuestion/)
})

test('the Remove and .gitignore commands take a staged path only as a single-quoted literal', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'create-pr', 'SKILL.md'), 'utf8')
  const section = doc.slice(doc.indexOf('### Secret gate findings'), doc.indexOf('## Step 4'))
  const remove = section.split('\n').find(line => line.startsWith('- **Remove**'))
  const ignore = section.split('\n').find(line => line.startsWith('- **Add to `.gitignore`**'))
  for (const line of [remove, ignore]) assert.ok(line.includes("`git rm --cached -- '<file>'`"), line)
  assert.ok(ignore.includes("`printf '\\n%s\\n' '<file>' >> .gitignore`"), ignore)
  assert.doesNotMatch(doc, /git rm --cached -- "?<file>/)
  assert.match(section, /always passed as a single-quoted literal/)
  assert.ok(section.includes("each embedded single quote written as `'\\''`"))
})

test('the documented commands unstage and ignore a path that holds shell syntax without running it', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'create-pr', 'SKILL.md'), 'utf8')
  const commands = /- \*\*Add to `\.gitignore`\*\* — [^\n]*?`(printf [^`]*)`[^\n]*?`(git rm [^`]*)`/.exec(doc)
  assert.ok(commands)
  for (const name of ['a$(touch pwned).pem', 'x;touch pwned;.key', 'two words.pem', "it's.key"]) {
    const r = repo()
    r.write('.gitignore', 'node_modules')
    r.write(name, 'x\n')
    r.git('add', '-A')
    for (const command of commands.slice(1)) {
      const run = spawnSync('sh', ['-c', command.replace('<file>', () => name.replaceAll("'", "'\\''"))], { cwd: r.dir, encoding: 'utf8' })
      assert.equal(run.status, 0, run.stderr)
    }
    r.git('add', '-A')
    assert.deepEqual(gate.scan(r.dir), { clean: true, files: [], secrets: [] }, name)
    assert.deepEqual(fs.readdirSync(r.dir).sort(), ['.git', '.gitignore', name].sort())
    assert.match(fs.readFileSync(path.join(r.dir, '.gitignore'), 'utf8'), /^node_modules\n/)
  }
})
