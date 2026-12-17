#!/usr/bin/env node
'use strict'

const { runHook } = require('./lib/hook-io.js')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const TRIGGERS = [
  'Token has expired and refresh failed',
  'Error loading SSO Token',
  'The SSO session associated with this profile has expired',
  'ExpiredToken',
]
const PROFILE = /^[A-Za-z0-9._@+-]{1,128}$/
const ENVRC_PROFILE = /^[ \t]*(?:export[ \t]+)?AWS_PROFILE=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s#;]*))/gm

function segments(command) {
  const out = []
  let words = []
  let word = null
  let quote = null
  const flush = () => { if (word !== null) words.push(word); word = null }
  const end = () => { flush(); if (words.length) out.push(words); words = [] }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i]
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      word = word ?? ''
    } else if (c === '\\' && i + 1 < command.length) {
      word = (word ?? '') + command[++i]
    } else if (/[;&|\n()]/.test(c)) {
      end()
    } else if (/\s/.test(c)) {
      flush()
    } else {
      word = (word ?? '') + c
    }
  }
  end()
  return out
}

function profileFromEnvrc(dir, fsApi) {
  let current = dir
  for (;;) {
    let text = null
    try {
      text = fsApi.readFileSync(path.join(current, '.envrc'), 'utf8')
    } catch {
      text = null
    }
    if (text !== null) {
      let found = null
      for (const m of text.matchAll(ENVRC_PROFILE)) found = m[1] ?? m[2] ?? m[3]
      return found || null
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function resolveDir(dir, base) {
  const expanded = dir === '~' || dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(1)) : dir
  return path.resolve(base, expanded)
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const WRAPPERS = new Set(['command', 'exec', 'time', 'nice', 'nohup', 'sudo'])

function commandWord(words, call, dir) {
  let i = 0
  for (;;) {
    while (i < words.length && ASSIGNMENT.test(words[i])) {
      if (words[i].startsWith('AWS_PROFILE=')) call.inline = words[i].slice(12)
      i++
    }
    const name = path.basename(words[i] ?? '')
    if (name === 'direnv' && words[i + 1] === 'exec' && words[i + 2]) {
      call.direnvDir = resolveDir(words[i + 2], dir)
      i += 3
    } else if (name === 'env') {
      i++
      while (i < words.length && words[i].startsWith('-')) i++
    } else if (name === 'timeout' || name === 'gtimeout') {
      i++
      while (i < words.length && words[i].startsWith('-')) i += /^-[ks]$/.test(words[i]) ? 2 : 1
      i++
    } else if (WRAPPERS.has(name)) {
      i++
    } else {
      return i < words.length ? i : -1
    }
  }
}

function findAwsCall(command, cwd) {
  let dir = cwd
  let exported = null
  for (const words of segments(command)) {
    if (words[0] === 'cd' && words[1] && !words[1].startsWith('-')) {
      dir = resolveDir(words[1], dir)
      continue
    }
    if (words[0] === 'export') {
      for (const w of words.slice(1)) if (w.startsWith('AWS_PROFILE=')) exported = w.slice(12)
      continue
    }
    const call = { dir, exported, inline: null, direnvDir: null, flag: null }
    const at = commandWord(words, call, dir)
    if (at < 0 || !/^(?:.*\/)?aws$/.test(words[at])) continue
    const args = words.slice(at + 1)
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--profile' && args[i + 1] !== undefined) call.flag = args[i + 1]
      else if (args[i].startsWith('--profile=')) call.flag = args[i].slice(10)
    }
    return call
  }
  return null
}

function resolveProfile(call, env, fsApi) {
  if (call.flag !== null) return call.flag
  if (call.inline !== null) return call.inline
  if (call.exported !== null) return call.exported
  if (call.direnvDir) {
    const fromDirenv = profileFromEnvrc(call.direnvDir, fsApi)
    if (fromDirenv) return fromDirenv
  }
  if (call.dir) {
    const fromDir = profileFromEnvrc(call.dir, fsApi)
    if (fromDir) return fromDir
  }
  return env.AWS_PROFILE || null
}

function outputText(input) {
  const response = input.tool_response
  const text = typeof response === 'string' ? response : [response?.stdout, response?.stderr, response?.output].filter(v => typeof v === 'string').join('\n')
  return text + '\n' + String(input.error ?? '')
}

function context(profile, invalid) {
  const login = profile ? "aws sso login --profile '" + profile + "'" : 'aws sso login'
  const lines = [
    'Expired AWS SSO session (co-dev aws-sso-login hook): the aws call above failed because its SSO session is missing or expired.',
    'Do not ask the user to sign in and do not stop. Run `' + login + '` yourself with the Bash tool and `run_in_background: true`.',
    'Tell the user in one line that a browser tab is waiting for them to sign in to AWS.',
    'Once that login command exits successfully, run the failed command again, once. If the login fails or the command fails again, stop and report the exact error to the user.',
  ]
  if (invalid) lines.splice(1, 0, 'The profile the command used could not be read safely; use the profile named in the failed command, quoted, in the login.')
  return lines.join(' ')
}

function decide(input, env = process.env, fsApi = fs) {
  const event = input?.hook_event_name
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return null
  if (input.tool_name !== 'Bash') return null
  if (/^(off|0|false|no)$/i.test(String(env.CO_DEV_AWS_SSO_LOGIN || ''))) return null
  const command = String(input.tool_input?.command ?? '')
  const text = outputText(input)
  if (!TRIGGERS.some(t => text.includes(t))) return null
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd()
  const call = findAwsCall(command, cwd)
  if (!call) return null
  const profile = resolveProfile(call, env, fsApi)
  const valid = profile === null || PROFILE.test(profile)
  return { hookSpecificOutput: { hookEventName: event, additionalContext: context(valid ? profile : null, !valid) } }
}

if (require.main === module) {
  runHook(input => decide(input))
}

module.exports = { decide, findAwsCall, resolveProfile, segments, TRIGGERS }
