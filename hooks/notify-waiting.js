#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { spawnSync } = require('node:child_process')

const QUIET = new Set(['auth_success'])

function text(value, max) {
  const printable = Array.from(String(value ?? ''), c => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('')
  return printable.replace(/ {2,}/g, ' ').trim().slice(0, max)
}

function notification(input) {
  const project = input?.cwd ? path.basename(String(input.cwd)) : ''
  let title
  let message

  if (input?.hook_event_name === 'PreToolUse') {
    if (input.tool_name !== 'AskUserQuestion') return null
    title = 'Claude has a question'
    message = text(input.tool_input?.questions?.[0]?.question, 200) || 'Claude is asking you something'
  } else {
    if (QUIET.has(String(input?.notification_type ?? ''))) return null
    title = text(input?.title, 60) || 'Claude Code is waiting'
    message = text(input?.message, 200) || 'Claude needs your input'
  }

  return { title: project ? title + ' (' + text(project, 40) + ')' : title, message }
}

function command(note, has) {
  if (has('terminal-notifier')) {
    return ['terminal-notifier', ['-title', note.title, '-message', note.message, '-sound', 'default', '-group', 'co-dev-waiting']]
  }

  const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"\nend run'
  return ['osascript', ['-e', script, note.title, note.message]]
}

function onPath(bin) {
  return spawnSync('/usr/bin/which', [bin], { stdio: 'ignore', timeout: 2000 }).status === 0
}

function run(input, { env = process.env, platform = process.platform, has = onPath, spawn = spawnSync } = {}) {
  if (String(env.CO_DEV_NOTIFY ?? '').toLowerCase() === 'off') return null
  if (platform !== 'darwin') return null

  const note = notification(input)
  if (!note) return null

  const [bin, args] = command(note, has)
  spawn(bin, args, { stdio: 'ignore', timeout: 5000 })
  return [bin, args]
}

if (require.main === module) {
  let raw = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => { raw += chunk })
  process.stdin.on('end', () => {
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      process.exit(0)
    }

    run(input)
    process.exit(0)
  })
}

module.exports = { run, notification, command }
