'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const hook = require('../hooks/aws-sso-login.js')

const SCRIPT = path.join(__dirname, '..', 'hooks', 'aws-sso-login.js')
const EXPIRED = 'Error when retrieving token from sso: Token has expired and refresh failed'

function tmpDir(envrc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aws-sso-hook-'))
  if (envrc !== undefined) fs.writeFileSync(path.join(dir, '.envrc'), envrc)
  return dir
}

function run(command, { stderr = EXPIRED, event = 'PostToolUse', cwd = tmpDir(), env = {}, error } = {}) {
  const input = { hook_event_name: event, tool_name: 'Bash', cwd, tool_input: { command } }
  if (event === 'PostToolUse') input.tool_response = { stdout: '', stderr }
  if (error !== undefined) input.error = error
  return hook.decide(input, env)
}

function context(out) {
  assert.ok(out, 'expected the hook to add context')
  return out.hookSpecificOutput.additionalContext
}

for (const trigger of hook.TRIGGERS) {
  test('fires on "' + trigger + '"', () => {
    const text = context(run('aws sts get-caller-identity --profile prod', { stderr: 'An error occurred: ' + trigger }))
    assert.match(text, /aws sso login --profile 'prod'/)
    assert.match(text, /run_in_background: true/)
    assert.match(text, /browser tab/)
    assert.match(text, /again, once/)
  })
}

test('reads --profile in its spaced, = and quoted forms', () => {
  assert.match(context(run('aws s3 ls --profile=staging')), /--profile 'staging'/)
  assert.match(context(run("aws s3 ls --profile 'my-prof'")), /--profile 'my-prof'/)
  assert.match(context(run('aws s3 ls --profile "dev.admin"')), /--profile 'dev.admin'/)
})

test('reads an inline or exported AWS_PROFILE', () => {
  assert.match(context(run('AWS_PROFILE=inline aws s3 ls')), /--profile 'inline'/)
  assert.match(context(run('export AWS_PROFILE=exported; aws s3 ls')), /--profile 'exported'/)
})

test('reads AWS_PROFILE from the .envrc of a direnv exec folder', () => {
  const org = tmpDir('export GITHUB_TOKEN=x\nexport AWS_PROFILE="org-sso"\n')
  const text = context(run('direnv exec ' + org + ' aws sts get-caller-identity'))
  assert.match(text, /--profile 'org-sso'/)
})

test('reads AWS_PROFILE from the .envrc of a cd target or the working folder and its parents', () => {
  const org = tmpDir("AWS_PROFILE='cd-sso'\n")
  assert.match(context(run('cd ' + org + ' && aws s3 ls')), /--profile 'cd-sso'/)
  const parent = tmpDir('export AWS_PROFILE=parent-sso\n')
  const child = path.join(parent, 'repo')
  fs.mkdirSync(child)
  assert.match(context(run('aws s3 ls', { cwd: child })), /--profile 'parent-sso'/)
})

test('--profile wins over every other source, and the hook environment is the last fallback', () => {
  const org = tmpDir('export AWS_PROFILE=envrc\n')
  assert.match(context(run('direnv exec ' + org + ' aws s3 ls --profile flag', { env: { AWS_PROFILE: 'env' } })), /--profile 'flag'/)
  assert.match(context(run('aws s3 ls', { env: { AWS_PROFILE: 'env' } })), /--profile 'env'/)
  const text = context(run('aws s3 ls'))
  assert.match(text, /`aws sso login` yourself/)
})

test('finds aws behind timeout, env and other wrappers', () => {
  assert.match(context(run('timeout -k 5 60 aws s3 ls --profile t')), /--profile 't'/)
  assert.match(context(run('env AWS_PROFILE=e aws s3 ls')), /--profile 'e'/)
  assert.match(context(run('/usr/local/bin/aws s3 ls --profile p | jq .')), /--profile 'p'/)
})

test('reads the error text of a failed call', () => {
  const text = context(run('aws s3 ls --profile f', { event: 'PostToolUseFailure', error: 'Exit code 255\n' + EXPIRED }))
  assert.match(text, /--profile 'f'/)
})

test('adds nothing when the output has no trigger string', () => {
  assert.strictEqual(run('aws s3 ls --profile prod', { stderr: 'AccessDenied' }), null)
})

test('adds nothing when the command does not run aws', () => {
  assert.strictEqual(run('grep -rn ExpiredToken skills/aws'), null)
  assert.strictEqual(run('echo aws', { stderr: 'ExpiredToken' }), null)
})

test('never puts an unsafe profile name in the login command', () => {
  const text = context(run("aws s3 ls --profile 'x; rm -rf ~'"))
  assert.doesNotMatch(text, /rm -rf/)
  assert.match(text, /could not be read safely/)
})

test('does nothing on other events, other tools or when switched off', () => {
  assert.strictEqual(hook.decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'aws s3 ls' }, tool_response: EXPIRED }), null)
  assert.strictEqual(hook.decide({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, tool_response: EXPIRED }), null)
  assert.strictEqual(run('aws s3 ls', { env: { CO_DEV_AWS_SSO_LOGIN: 'off' } }), null)
})

test('the script prints the context as hook JSON and exits 0 on bad input', () => {
  const input = JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: tmpDir(), tool_input: { command: 'aws s3 ls --profile s' }, tool_response: { stdout: '', stderr: EXPIRED } })
  const ok = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' })
  assert.strictEqual(ok.status, 0)
  assert.match(JSON.parse(ok.stdout).hookSpecificOutput.additionalContext, /--profile 's'/)
  const bad = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' })
  assert.strictEqual(bad.status, 0)
  assert.strictEqual(bad.stdout, '')
})
