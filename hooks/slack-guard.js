#!/usr/bin/env node
'use strict'

const COMPOSE = /(send|schedule|draft|post|reply)/i
const NOT_COMPOSE = /(^|[_-])(list|get|search|read|delete|canvas|canvases|react|reaction|reactions|upload)([_-]|$)/i
const SKIP_KEY = /(^|_)(channel|channels|channel_id|user|user_id|users|thread_ts|ts|post_at|id|ids|url|link|attachments?|files?|blocks)$/i
const BODY_KEY = /(message|text|body|content|markdown)/i

const GROUP = /^(all|everyone|everybody|team|folks|guys|y'all|there|(à )?tous|(à )?toutes|tout le monde|l'équipe|la team|<!(channel|here|everyone)>|@(channel|here|everyone))(?![\p{L}\d])/iu
const GREETING = /^\s*(hi|hello|hey|bonjour|salut|coucou|good (morning|afternoon|evening))\b\s*(.{0,40}?)\s*([,!:](?=\s|$)|$)/i
const SIGN_OFF = /^(thanks|thank you|many thanks|merci|merci beaucoup|cheers|best|regards|best regards|kind regards|cordialement|bonne journée|à plus|a\+)\s*[,!.]?$/i
const NAMED = /^([^,]+),\s*(.+?)\s*\.?$/u
const NAME = /^-?\s*\p{Lu}[\p{L}'-]*(\s+\p{Lu}[\p{L}'-]*){0,2}\s*$/u

const MARKDOWN = [
  ['Markdown bold ("**text**"); Slack bold is *text*', /\*\*[^*\n]+\*\*|__[^_\n]+__/],
  ['a Markdown heading ("# "); use a *bold* line instead', /^\s*#{1,6}\s/],
  ['a Markdown table row ("| a | b |"); use bullets or a code block', /^\s*\|.*\|\s*$/],
  ['a Markdown link ("[text](url)"); Slack links are <url|text>', /\[[^\]\n]+\]\((https?:|mailto:)[^)\s]+\)/],
]

function isComposeTool(name) {
  if (!/^mcp__/.test(name) || !/slack/i.test(name)) return false

  const op = name.split('__').pop()
  return COMPOSE.test(op) && !NOT_COMPOSE.test(op)
}

function fields(value, key = '', out = []) {
  if (typeof value === 'string') out.push({ key, value })
  else if (Array.isArray(value)) value.forEach(v => fields(v, key, out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!SKIP_KEY.test(k)) fields(v, k, out)
  }

  return out
}

function withoutCode(text) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ')
}

function greeting(lines) {
  const first = lines.find(l => l.trim())
  const match = first !== undefined && GREETING.exec(first)
  if (!match) return null

  const who = match[3].trim()
  const alone = !first.slice(match[0].length).trim()
  if (GROUP.test(who) || (!who && !alone)) return null

  return 'a greeting ' + JSON.stringify(first.trim().slice(0, 40)) + '; open with the point instead'
}

function signOff(lines) {
  const rest = lines.filter(l => l.trim()).map(l => l.trim())
  const last = rest[rest.length - 1]
  const before = rest[rest.length - 2]

  const named = last !== undefined && NAMED.exec(last)

  if (named && SIGN_OFF.test(named[1].trim()) && NAME.test(named[2])) return 'a sign-off ' + JSON.stringify(last) + '; Slack already shows who sent it'
  if (before !== undefined && SIGN_OFF.test(before) && NAME.test(last)) return 'a sign-off ' + JSON.stringify(before + ' ' + last) + '; Slack already shows who sent it'

  return null
}

function problems(input) {
  const found = []

  for (const { key, value } of fields(input)) {
    if (!BODY_KEY.test(key) || !value.trim()) continue

    const lines = withoutCode(value).split('\n')
    const hello = greeting(lines)
    const bye = signOff(lines)

    if (hello) found.push(hello)
    if (bye) found.push(bye)

    for (const [label, pattern] of MARKDOWN) {
      const line = lines.find(l => pattern.test(l))
      if (line !== undefined) found.push(label + ': ' + JSON.stringify(line.trim().slice(0, 60)))
    }
  }

  return found
}

function decide(input, env = process.env) {
  if (String(env.CO_DEV_SLACK_GUARD ?? '').toLowerCase() === 'off') return null

  const name = String(input?.tool_name ?? '')
  if (!isComposeTool(name)) return null

  const found = problems(input.tool_input ?? {})
  if (!found.length) return null

  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Slack message blocked by the house Slack style: ' + found.join('; ') + '. Rewrite it as a chat message and call the tool again: no greeting to a person and no sign-off, the point in the first line, and Slack formatting (*bold*, _italic_, <url|text> links, bullets, backticks for code). The co-dev:slack-writing skill has the full rules.',
    },
  }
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

    const out = decide(input)
    if (out) process.stdout.write(JSON.stringify(out))
    process.exit(0)
  })
}

module.exports = { decide, isComposeTool, problems, withoutCode }
