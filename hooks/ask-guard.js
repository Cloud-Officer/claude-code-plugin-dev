#!/usr/bin/env node
'use strict'

const fs = require('node:fs')

const MIN_TOOL_CALLS = 10

const WAITING = [
  /\bwaiting (for|on) (your|you)\b/i,
  /\b(let me know|tell me) (if|whether|which|what|how|when)\b/i,
  /\b(which|what) (one |option |approach )?(do|would) you (prefer|want|like|choose)\b/i,
  /\b(should|shall|can|may) I (proceed|continue|go ahead|open|push|merge|delete|start)\b/i,
  /\bplease (confirm|choose|pick|advise|decide)\b/i,
  /\b(do you want|would you like) me to\b/i,
  /\bj'attends (ta|votre) réponse\b/i,
  /\b(dis|dites)-moi (si|lequel|laquelle|quel|quelle|comment)\b/i,
  /\b(veux|voulez)-(tu|vous) que\b/i,
  /\bdois-je\b/i,
]

function withoutCode(text) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]+`/g, ' ')
}

function tail(text) {
  const lines = withoutCode(text).split('\n').map(l => l.trim()).filter(Boolean)
  return lines.slice(-6).join('\n')
}

function asksInText(message) {
  if (typeof message !== 'string' || !message.trim()) return null

  const end = tail(message)
  if (!end) return null

  const last = end.split('\n').pop()
  if (/\?\s*[*_)"'»]*\s*$/.test(last)) return last.slice(0, 120)

  for (const pattern of WAITING) {
    const match = pattern.exec(end)
    if (match) return match[0]
  }

  return null
}

function isPrompt(entry) {
  if (entry?.type !== 'user' || entry.isMeta) return false

  const content = entry.message?.content
  if (typeof content === 'string') return content.trim() !== ''
  if (!Array.isArray(content)) return false

  return !content.some(b => b?.type === 'tool_result') && content.some(b => b?.type === 'text')
}

function toolCallsThisTurn(transcriptPath, read = fs.readFileSync) {
  let raw
  try {
    raw = read(transcriptPath, 'utf8')
  } catch {
    return 0
  }

  const lines = raw.split('\n')
  let count = 0

  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue

    let entry
    try {
      entry = JSON.parse(lines[i])
    } catch {
      continue
    }

    if (isPrompt(entry)) break
    if (entry.type === 'assistant' && Array.isArray(entry.message?.content)) {
      count += entry.message.content.filter(b => b?.type === 'tool_use').length
    }
  }

  return count
}

function decide(input, env = process.env, read = fs.readFileSync) {
  if (String(env.CO_DEV_ASK_GUARD ?? '').toLowerCase() === 'off') return null
  if (!input || input.stop_hook_active) return null

  const found = asksInText(input.last_assistant_message)
  if (!found) return null

  const min = Number.parseInt(env.CO_DEV_ASK_GUARD_MIN_TOOLS ?? '', 10)
  const threshold = Number.isInteger(min) && min >= 0 ? min : MIN_TOOL_CALLS
  if (typeof input.transcript_path !== 'string' || toolCallsThisTurn(input.transcript_path, read) < threshold) return null

  return {
    decision: 'block',
    reason: 'Your turn ends with a question to the user in plain text (' + JSON.stringify(found) + '). In a long run it scrolls away and the user never sees that you are waiting. If you truly need an answer before going on, ask it now with the AskUserQuestion tool, every pending question in one call. If the choice can be undone, take your recommended option, record it under "Assumptions / decisions to review" for the final summary and PR body, and keep working. If the question was only an offer of optional follow-up work, end the turn with a statement instead.',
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

module.exports = { decide, asksInText, withoutCode, toolCallsThisTurn, isPrompt, MIN_TOOL_CALLS }
