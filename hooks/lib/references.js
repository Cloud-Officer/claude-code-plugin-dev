'use strict'

const NOT_JIRA = new Set(['AES', 'ASVS', 'CIS', 'CVE', 'CWE', 'ECMA', 'GDPR', 'GHSA', 'GPT', 'HIPAA', 'HTTP', 'IEC', 'IPV', 'ISO', 'JSR', 'LTS', 'NIST', 'OWASP', 'PCI', 'PEP', 'RFC', 'RSA', 'SHA', 'SOC', 'SSL', 'TLS', 'UTF', 'WCAG'])
const REFS = /(?<![\w&/#.-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+)#(\d+)|#(\d+)|([A-Z][A-Z0-9]{1,9})-(\d{1,7}))(?![\w/-])/g
const URL_TOKEN = /https?:\/\/[^\s<>()[\]`"']+/g
const PATH_TOKEN = /(?<![\w@/.:~\\-])((?:~\/|\.{1,2}\/|\/)?(?:[\w@+-][\w@.+-]*\/)*[\w@+-][\w@.+-]*\.[A-Za-z][A-Za-z0-9]{0,9})(?::(\d+)(?:-(\d+))?|#L(\d+)(?:-L?(\d+))?)?(?![\w/])/g
const PLACEHOLDER = /[{}$<>*]|\.\.\.|…/
const PLACEHOLDER_HOST = /^(localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[::1\])$|(^|\.)example\.(com|org|net)$|\.(test|invalid|example|localhost|local)$/
const ATTRIBUTION = /^claude\.ai\/code\/session_/
const GITHUB_ITEM = /^github\.com\/([A-Za-z0-9][\w.-]*)\/([\w.-]+)\/(?:pull|issues)\/(\d+)(?:\/|$)/i
const FENCE = /^\s{0,3}(`{3,}|~{3,})/
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/
const QUOTE_WORDS = 6

function withoutCodeBlocks(text) {
  const out = []
  let fence = null
  let inCode = false
  let previous = ''
  let inList = false

  for (const line of String(text ?? '').split('\n')) {
    const open = FENCE.exec(line)
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.trim().slice(open[1].length).trim()) fence = null
      out.push('')
      continue
    }
    if (open) {
      fence = open[1]
      out.push('')
      continue
    }

    const indented = /^( {4}|\t)/.test(line) && line.trim() !== ''
    if (indented && (inCode || (previous.trim() === '' && !inList))) {
      inCode = true
      out.push('')
      continue
    }
    if (line.trim() !== '') {
      inCode = false
      if (LIST_ITEM.test(line)) inList = true
      else if (!/^\s/.test(line)) inList = false
    }

    previous = line
    out.push(line)
  }

  return out.join('\n')
}

function trimUrl(raw) {
  let url = raw
  for (;;) {
    const next = url.replace(/[.,;:!?)\]}'"*_]+$/, '')
    if (next === url) return url
    url = next
  }
}

function urlKey(raw) {
  const text = trimUrl(String(raw ?? ''))
  if (PLACEHOLDER.test(text)) return null

  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || PLACEHOLDER_HOST.test(url.hostname)) return null

  const key = url.host + url.pathname.replace(/\/+$/, '') + url.search
  return ATTRIBUTION.test(key) ? null : key
}

function itemOfUrl(key) {
  const m = GITHUB_ITEM.exec(key ?? '')
  return m ? (m[1] + '/' + m[2] + '#' + m[3]).toLowerCase() : null
}

function withoutQuery(raw) {
  return String(raw).replace(/\?[^#\s]*/, '')
}

function extract(text) {
  const source = String(text ?? '')
  const urls = []
  const items = []
  const keys = []
  const paths = []

  for (const m of source.matchAll(URL_TOKEN)) {
    const key = urlKey(m[0])
    if (key) urls.push({ raw: trimUrl(m[0]), key })
  }

  const rest = source.replace(URL_TOKEN, ' ')

  for (const m of rest.matchAll(REFS)) {
    if (m[1]) items.push({ raw: m[0], key: (m[1] + '#' + m[2]).toLowerCase() })
    else if (m[3]) items.push({ raw: m[0], key: '#' + m[3] })
    else if (!NOT_JIRA.has(m[4])) keys.push({ raw: m[0], key: m[4] + '-' + m[5] })
  }

  for (const m of rest.matchAll(PATH_TOKEN)) {
    const line = m[2] ?? m[4]
    const end = m[3] ?? m[5]
    if (!m[1].includes('/') && line === undefined) continue
    paths.push({ raw: m[0], path: m[1], line: line === undefined ? null : Number(line), end: end === undefined ? null : Number(end) })
  }

  return { urls, items, keys, paths }
}

function words(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
}

function hash(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36)
}

function shingles(text) {
  const list = words(text)
  const out = new Set()
  for (let i = 0; i + QUOTE_WORDS <= list.length; i++) out.add(hash(list.slice(i, i + QUOTE_WORDS).join(' ')))
  return out
}

function quotes(text) {
  const found = []
  const lines = String(text ?? '').split('\n')
  let block = []

  const flush = () => {
    if (block.length) found.push(block.join(' '))
    block = []
  }

  for (const line of lines) {
    const quoted = /^\s{0,3}>\s?(.*)$/.exec(line)
    if (quoted) {
      block.push(quoted[1])
      continue
    }
    flush()
    for (const m of line.matchAll(/"([^"\n]+)"|“([^”\n]+)”/g)) found.push(m[1] ?? m[2])
  }
  flush()

  return found.map(q => q.trim()).filter(q => words(q).length >= QUOTE_WORDS)
}

function quoteFound(quote, known) {
  const list = words(quote)
  for (let i = 0; i + QUOTE_WORDS <= list.length; i++) {
    if (!known.has(hash(list.slice(i, i + QUOTE_WORDS).join(' ')))) return false
  }
  return true
}

module.exports = { NOT_JIRA, REFS, withoutCodeBlocks, urlKey, itemOfUrl, withoutQuery, extract, shingles, quotes, quoteFound }
