'use strict'

function scan(command) {
  const out = []
  const bodies = []
  const pending = []
  let quote = null

  for (const line of String(command ?? '').split('\n')) {
    if (pending.length) {
      const doc = pending[0]
      const text = doc.strip ? line.replace(/^\t+/, '') : line
      if (text === doc.word) bodies.push(pending.shift().lines.join('\n'))
      else doc.lines.push(text)
      continue
    }

    out.push(line)

    for (let i = 0; i < line.length; i++) {
      const c = line[i]
      if (quote) {
        if (c === '\\' && quote === '"') i++
        else if (c === quote) quote = null
      } else if (c === '\\') {
        i++
      } else if (c === "'" || c === '"') {
        quote = c
      } else if (c === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
        const m = /^<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([\w.-]+))/.exec(line.slice(i))
        if (m) {
          pending.push({ strip: m[1] === '-', word: m[2] ?? m[3] ?? m[4], lines: [] })
          i += m[0].length - 1
        }
      } else if (c === '<' && line.startsWith('<<<', i)) {
        i += 2
      }
    }
  }

  for (const doc of pending) bodies.push(doc.lines.join('\n'))
  return { command: out.join('\n'), bodies }
}

function stripHeredocs(command) {
  return scan(command).command
}

function heredocBodies(command) {
  return scan(command).bodies
}

function openerAt(src, i) {
  const re = /<<(-?)[ \t]*(?:'([^']+)'|"([^"]+)"|\\?([\w.-]+))/y
  re.lastIndex = i
  const m = re.exec(src)
  return m && { strip: m[1] === '-', word: m[2] ?? m[3] ?? m[4], length: m[0].length }
}

function bodiesEnd(src, newline, pending) {
  let at = newline
  while (pending.length && at < src.length) {
    const eol = src.indexOf('\n', at + 1)
    const stop = eol === -1 ? src.length : eol
    const line = src.slice(at + 1, stop)
    if ((pending[0].strip ? line.replace(/^\t+/, '') : line) === pending[0].word) pending.shift()
    at = stop
  }
  return at
}

module.exports = { stripHeredocs, heredocBodies, openerAt, bodiesEnd }
