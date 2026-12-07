'use strict'

const fs = require('node:fs')
const path = require('node:path')

const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/
const GITHUB_REMOTE = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?:\.git)?\/?$/

function respond(raw, decide) {
  let out
  try {
    out = decide(JSON.parse(raw))
  } catch {
    out = null
  }
  return out ? JSON.stringify(out) : ''
}

function runHook(decide, { stdin = process.stdin, stdout = process.stdout, exit = process.exit } = {}) {
  let raw = ''
  stdin.setEncoding('utf8')
  stdin.on('data', chunk => { raw += chunk })
  stdin.on('end', () => {
    const text = respond(raw, decide)
    if (text) stdout.write(text)
    exit(0)
  })
}

function deny(reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writePrivate(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, data, { mode: 0o600 })
  } catch {
    return false
  }
  return true
}

function parseRemote(url) {
  const m = GITHUB_REMOTE.exec(String(url || '').trim())
  if (!m || !NAME.test(m[1]) || !NAME.test(m[2])) return null
  return { owner: m[1], repo: m[2] }
}

module.exports = { runHook, respond, deny, readJson, writePrivate, parseRemote, NAME }
