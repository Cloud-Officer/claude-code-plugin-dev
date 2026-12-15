#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']

const CLDR_CARDINALS = {
  'other': 'bm bo dz hnj id ig ii ja jbo jv jw kde kea km ko lkt lo ms my nqo osa sah ses sg su th to tpi und vi wo yo yue zh',
  'one other': 'af ak am an as ast az bg bho bn brx ce ceb cgg chr ckb da de doi dv ee el en eo et eu fa ff fi fil fo fur fy gl gsw gu guw ha haw hi hu hy ia io is jgo jmc ka kab kaj kcg kk kkj kl kn ks ksb ku ky lb lg lij ln mas mg mgo mk ml mn mr nah nb nd ne nl nn nnh no nr nso ny nyn om or os pa pap pcm ps rm rof rwk saq sc sd sdh seh si sn so sq ss ssy st sv sw syr ta te teo ti tig tk tl tn tr ts tzm ug ur uz ve vo vun wa wae xh xog yi zu',
  'one many other': 'ca es fr it lld pt scn vec',
  'one two other': 'he iu naq sat se sma smi smj smn sms',
  'one few other': 'bs hr mo ro sh shi sr',
  'zero one other': 'ksh lag lv prg',
  'one few many other': 'be cs lt pl ru sk uk',
  'one two few other': 'dsb gd hsb sl',
  'one two few many other': 'br ga gv mt',
  'zero one two few many other': 'ar ars cy kw'
}

const PLURALS = new Map()

for (const [categories, languages] of Object.entries(CLDR_CARDINALS)) {
  for (const language of languages.split(' ')) PLURALS.set(language, categories.split(' '))
}

const PRINTF = String.raw`%(?:#@[A-Za-z0-9_]+@|arg\b|(?:\d+\$)?[-+0#']*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|q|z|t|j|L)?[@dDuUxXoOfFeEgGcCsSaAp])`
const RAILS = String.raw`%\{[^{}]+\}|%<[^<>]+>[-+ 0#]*\d*(?:\.\d+)?[A-Za-z]`
const I18NEXT = String.raw`\{\{[^{}]+\}\}|\$t\([^()]*\)`
const HTML = String.raw`<\/?[A-Za-z][^<>]*>`
const PROTECTED = String.raw`&(?:[A-Za-z]+|#\d+|#x[0-9A-Fa-f]+);|\\u[0-9A-Fa-f]{4}|\\.|<!\[CDATA\[|\]\]>`
const TOKENS = {
  rails: [RAILS, HTML],
  android: [PRINTF, HTML],
  xcstrings: [PRINTF, HTML],
  json: [I18NEXT, RAILS, PRINTF, HTML]
}
const ICU_HINT = /\{\s*[^\s{},]+\s*,\s*(?:plural|selectordinal|select)\s*,/
const ICU_SIMPLE_TYPES = new Set(['number', 'date', 'time', 'spellout', 'ordinal', 'duration'])
const LOCALE = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/
const PSEUDO_LOCALE = /^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$/
const RUBY_YAML = 'print JSON.generate(YAML.safe_load(File.read(ARGV[0], encoding: "UTF-8"), permitted_classes: [Symbol, Date], aliases: true))'
const ACCENTS = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'î', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ',
  n: 'ñ', o: 'ö', p: 'þ', q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ', u: 'û', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Î', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ',
  N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Û', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž'
}
const USAGE = 'usage: check.js check [--source <locale>] [--json] <file>... | pseudo --locale <code> [--source <locale>] <file>'

class Unchecked extends Error {}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function pluralCategories(locale) {
  return PLURALS.get(String(locale).toLowerCase().split(/[-_]/)[0]) || null
}

function tokenPattern(format, extra) {
  return new RegExp(['%%', ...(extra ? [extra] : []), ...TOKENS[format]].join('|'), 'g')
}

function placeholders(text, format, shown) {
  const out = []
  let position = 0

  for (const [token] of String(text).matchAll(tokenPattern(format))) {
    if (token === '%%') continue

    if (token.startsWith('%') && !/^%(?:[{<]|#@|arg\b)/.test(token)) {
      const match = /^%(?:(\d+)\$)?(.*)$/s.exec(token)

      out.push('%' + (match[1] || String(++position)) + '$' + match[2])
    } else if (token.startsWith('{{')) {
      out.push('{{' + token.slice(2, -2).replace(/^\s*-\s*/, '').split(',')[0].trim() + '}}')
    } else {
      out.push(token)
    }

    if (shown && !shown.has(out[out.length - 1])) shown.set(out[out.length - 1], token)
  }

  return out
}

function parseIcu(text) {
  const args = new Set()
  const plurals = []
  const spans = []
  const word = /[^\s{}#,'|=]+/y
  let i = 0

  const fail = message => { throw new Error(message + ' at offset ' + i) }
  const space = () => { while (i < text.length && /\s/.test(text[i])) i++ }
  const name = () => {
    word.lastIndex = i
    const match = word.exec(text)

    if (!match) return ''
    i += match[0].length

    return match[0]
  }

  function message(inPlural, nested) {
    let start = i
    const flush = () => { if (i > start) spans.push([start, i]) }

    while (i < text.length) {
      const c = text[i]
      const next = text[i + 1] || ''

      if (c === "'" && next === "'") {
        flush()
        i += 2
        start = i
      } else if (c === "'" && (/[{}|]/.test(next) || (inPlural && next === '#'))) {
        flush()
        let j = i + 1

        while (j < text.length && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1
        i = Math.min(j + 1, text.length)
        start = i
      } else if (c === '{') {
        flush()
        i++
        argument(inPlural)
        start = i
      } else if (c === '}') {
        if (!nested) fail('unmatched "}"')
        break
      } else if (c === '#' && inPlural) {
        flush()
        i++
        start = i
      } else {
        i++
      }
    }

    flush()
    if (nested && i >= text.length) fail('unclosed "{"')
  }

  function argument(inPlural) {
    space()
    const arg = name()

    if (!arg) fail('missing argument name')
    args.add(arg)
    space()

    if (text[i] === '}') {
      i++

      return
    }

    if (text[i] !== ',') fail('expected "," or "}" after "' + arg + '"')
    i++
    space()
    const type = name()

    space()

    if (type === 'plural' || type === 'selectordinal' || type === 'select') {
      if (text[i] !== ',') fail('expected "," after ' + type)
      i++
      space()

      if (type !== 'select' && text.startsWith('offset:', i)) {
        i += 7
        space()
        if (!/\d/.test(text[i] || '')) fail('offset needs a number')
        while (/\d/.test(text[i] || '')) i++
        space()
      }

      const selectors = []

      while (text[i] !== '}') {
        if (i >= text.length) fail('unclosed "{"')
        let selector

        if (text[i] === '=') {
          const digits = /\d+/y

          i++
          digits.lastIndex = i
          const match = digits.exec(text)

          if (!match) fail('"=" needs a number')
          i += match[0].length
          selector = '=' + match[0]
        } else {
          selector = name()
        }

        if (!selector) fail('expected a case in "' + arg + '"')
        if (type !== 'select' && !selector.startsWith('=') && !CATEGORIES.includes(selector)) fail('unknown plural category "' + selector + '" in "' + arg + '"')
        space()
        if (text[i] !== '{') fail('expected "{" after "' + selector + '"')
        i++
        message(inPlural || type !== 'select', true)
        i++
        selectors.push(selector)
        space()
      }

      i++
      if (!selectors.includes('other')) fail(type + ' "' + arg + '" has no "other" case')
      if (type !== 'select') plurals.push({ name: arg, ordinal: type === 'selectordinal', categories: selectors.filter(s => !s.startsWith('=')) })

      return
    }

    if (!ICU_SIMPLE_TYPES.has(type)) fail(type ? 'unknown argument type "' + type + '"' : 'missing argument type')

    if (text[i] === ',') {
      let depth = 0

      i++

      while (i < text.length && !(text[i] === '}' && depth === 0)) {
        if (text[i] === '{') depth++
        if (text[i] === '}') depth--
        i++
      }
    }

    if (text[i] !== '}') fail('unclosed "{"')
    i++
  }

  message(false, false)

  return { args, plurals, spans }
}

function looksIcu(text, format) {
  if (format === 'json') return /[{}]/.test(text.replace(new RegExp(I18NEXT + '|' + RAILS, 'g'), ''))

  return ICU_HINT.test(text)
}

function analyze(text, format, shown) {
  const value = String(text)
  const result = { tokens: placeholders(value, format, shown), icu: null, error: null }

  if (looksIcu(value, format)) {
    try {
      result.icu = parseIcu(value)
      for (const arg of result.icu.args) result.tokens.push('{' + arg + '}')
    } catch (error) {
      result.error = error.message
    }
  }

  return result
}

function diffTokens(source, target, multiset) {
  if (!multiset) {
    const from = new Set(source)
    const to = new Set(target)

    return { missing: [...from].filter(t => !to.has(t)), extra: [...to].filter(t => !from.has(t)) }
  }

  const counts = new Map()

  for (const token of source) counts.set(token, (counts.get(token) || 0) + 1)
  for (const token of target) counts.set(token, (counts.get(token) || 0) - 1)
  const missing = []
  const extra = []

  for (const [token, count] of counts) {
    for (let n = 0; n < Math.abs(count); n++) (count > 0 ? missing : extra).push(token)
  }

  return { missing, extra }
}

function flatten(value, prefix, out) {
  if (value === null || value === undefined) return
  const join = key => (prefix === '' ? String(key) : prefix + '.' + key)

  if (Array.isArray(value)) value.forEach((item, n) => flatten(item, join(n), out))
  else if (isObject(value)) for (const [key, item] of Object.entries(value)) flatten(item, join(key), out)
  else out.set(prefix, String(value))

  return out
}

function i18nextEntries(data, namespace) {
  const entries = new Map()

  for (const [key, text] of flatten(data, '', new Map())) {
    const match = /^(.+?)(_ordinal)?_(zero|one|two|few|many|other)$/.exec(key)
    const id = namespace + (match ? match[1] + (match[2] || '') : key)

    if (!match) {
      entries.set(id, { text })
      continue
    }

    const existing = entries.get(id)
    const entry = existing && existing.plural ? existing : { plural: {}, ordinal: Boolean(match[2]) }

    entry.plural[match[3]] = text
    entries.set(id, entry)
  }

  return entries
}

function isPluralHash(value) {
  if (!isObject(value)) return false
  const keys = Object.keys(value)

  return keys.length > 0 && keys.every(k => CATEGORIES.includes(k)) && (keys.includes('one') || keys.includes('other')) && Object.values(value).every(v => !isObject(v) && !Array.isArray(v))
}

function railsEntries(value, prefix, out) {
  const join = key => (prefix === '' ? String(key) : prefix + '.' + key)

  if (value === null || value === undefined) return out

  if (isPluralHash(value)) {
    const plural = {}

    for (const [category, text] of Object.entries(value)) if (text !== null) plural[category] = String(text)
    out.set(prefix, { plural })
  } else if (Array.isArray(value)) {
    value.forEach((item, n) => railsEntries(item, join(n), out))
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) railsEntries(item, join(key), out)
  } else {
    out.set(prefix, { text: String(value) })
  }

  return out
}

function isLocale(name, source) {
  return LOCALE.test(name) && (pluralCategories(name) !== null || name.toLowerCase() === String(source).toLowerCase())
}

function jsonLocale(file, source) {
  const base = path.basename(file, path.extname(file))
  const last = base.split('.').pop()
  const parent = path.basename(path.dirname(file))

  if (isLocale(last, source)) return { locale: last, namespace: '' }
  if (isLocale(parent, source)) return { locale: parent, namespace: base + ':' }

  return null
}

function readJson(file, text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Unchecked('not valid JSON: ' + error.message)
  }
}

function loadJson(file, text, source) {
  const data = readJson(file, text)

  if (!isObject(data)) throw new Unchecked('expected a JSON object')
  const named = jsonLocale(file, source)

  if (named) return { source, pieces: [{ locale: named.locale, entries: i18nextEntries(data, named.namespace) }] }
  const keys = Object.keys(data)

  if (keys.length && keys.every(k => isLocale(k, source) && isObject(data[k]))) {
    return { source, pieces: keys.map(locale => ({ locale, entries: i18nextEntries(data[locale], '') })) }
  }

  throw new Unchecked('cannot tell which locale this file holds; name it after the locale (pl.json) or its folder (pl/common.json)')
}

function readYaml(file, options = {}) {
  const run = spawnSync(options.ruby || 'ruby', ['-ryaml', '-rjson', '-rdate', '-e', RUBY_YAML, file], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

  if (run.error) throw new Unchecked(run.error.code === 'ENOENT' ? 'ruby is not installed, so this Rails YAML file was not checked' : 'ruby failed: ' + run.error.message)
  if (run.status !== 0) throw new Unchecked('YAML could not be read: ' + (String(run.stderr).trim().split('\n')[0] || 'ruby exited ' + run.status))

  return JSON.parse(run.stdout)
}

function loadRails(file, source, options) {
  const data = readYaml(file, options)

  if (!isObject(data) || !Object.values(data).every(isObject)) throw new Unchecked('expected top-level locale keys (en:, pl:)')

  return { source, pieces: Object.entries(data).map(([locale, tree]) => ({ locale, entries: railsEntries(tree, '', new Map()) })) }
}

function androidLocale(dir, source) {
  const name = path.basename(dir)

  if (name === 'values') return source
  if (!name.startsWith('values-')) return null
  const parts = name.slice(7).split('-')

  if (parts[0].startsWith('b+')) return parts[0].slice(2).split('+').join('-')
  if (!/^[a-z]{2,3}$/.test(parts[0])) return null

  return /^r(?:[A-Z]{2}|\d{3})$/.test(parts[1] || '') ? parts[0] + '-' + parts[1].slice(1) : parts[0]
}

function attributes(text) {
  const out = {}

  for (const match of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[match[1]] = match[2] ?? match[3]

  return out
}

function stripXmlComments(text) {
  let out = ''
  let at = 0

  for (let open = text.indexOf('<!--'); open !== -1; open = text.indexOf('<!--', at)) {
    out += text.slice(at, open)
    const close = text.indexOf('-->', open + 4)

    if (close === -1) return out
    at = close + 3
  }

  return out + text.slice(at)
}

function parseAndroid(text) {
  const body = stripXmlComments(text)

  if (!/<resources[\s>]/.test(body)) throw new Unchecked('no <resources> element')
  const resources = []
  const element = /<(string-array|plurals|string)(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/g

  for (const match of body.matchAll(element)) {
    const attrs = attributes(match[2])

    if (!attrs.name) continue
    const resource = { kind: match[1], name: attrs.name, translatable: attrs.translatable !== 'false' }

    if (match[1] === 'string') resource.text = match[3] ?? ''
    else resource.items = [...(match[3] || '').matchAll(/<item\b([^>]*?)(?:\/>|>([\s\S]*?)<\/item\s*>)/g)].map(item => ({ quantity: attributes(item[1]).quantity, text: item[2] ?? '' }))
    resources.push(resource)
  }

  return resources
}

function loadAndroid(file, text, source) {
  const locale = androidLocale(path.dirname(file), source)

  if (!locale) throw new Unchecked('the folder ' + path.basename(path.dirname(file)) + ' is not a values or values-<locale> folder')
  const entries = new Map()

  for (const resource of parseAndroid(text)) {
    if (!resource.translatable) continue
    if (resource.kind === 'string') entries.set(resource.name, { text: resource.text })
    else if (resource.kind === 'plurals') entries.set(resource.name, { plural: Object.fromEntries(resource.items.filter(i => i.quantity).map(i => [i.quantity, i.text])) })
    else resource.items.forEach((item, n) => entries.set(resource.name + '[' + n + ']', { text: item.text }))
  }

  return { source, pieces: [{ locale, entries }] }
}

function catalogForms(plural) {
  return Object.fromEntries(Object.entries(plural).filter(([, v]) => v && v.stringUnit).map(([category, v]) => [category, v.stringUnit.value ?? '']))
}

function catalogNode(key, node, out) {
  if (!isObject(node)) return
  const variations = node.variations || {}

  if (node.stringUnit) out.set(key, { text: node.stringUnit.value ?? '' })
  if (variations.plural) out.set(key, { plural: catalogForms(variations.plural) })
  for (const [device, sub] of Object.entries(variations.device || {})) catalogNode(key + ' [device:' + device + ']', sub, out)

  for (const [name, sub] of Object.entries(node.substitutions || {})) {
    if (sub && sub.variations && sub.variations.plural) out.set(key + ' [substitution:' + name + ']', { plural: catalogForms(sub.variations.plural) })
  }
}

function loadCatalog(file, text) {
  const data = readJson(file, text)

  if (!isObject(data) || !isObject(data.strings) || typeof data.sourceLanguage !== 'string') throw new Unchecked('not a String Catalog (no sourceLanguage or strings)')
  const source = data.sourceLanguage
  const locales = new Map([[source, new Map()]])
  const of = locale => locales.get(locale) || locales.set(locale, new Map()).get(locale)

  for (const [key, entry] of Object.entries(data.strings)) {
    if (isObject(entry) && entry.shouldTranslate === false) continue
    const localizations = (isObject(entry) && entry.localizations) || {}

    if (!localizations[source]) of(source).set(key, { text: key })
    for (const [locale, node] of Object.entries(localizations)) catalogNode(key, node, of(locale))
  }

  return { source, pieces: [...locales].map(([locale, entries]) => ({ locale, entries })) }
}

function formatOf(file) {
  const ext = path.extname(file).toLowerCase()

  if (ext === '.yml' || ext === '.yaml') return 'rails'
  if (ext === '.xcstrings') return 'xcstrings'
  if (ext === '.xml') return 'android'
  if (ext === '.json') return 'json'

  return null
}

function load(format, file, source, options) {
  if (format === 'rails') return loadRails(file, source, options)
  const text = fs.readFileSync(file, 'utf8')

  if (format === 'xcstrings') return loadCatalog(file, text)
  if (format === 'android') return loadAndroid(file, text, source)

  return loadJson(file, text, source)
}

function texts(entry) {
  return entry.plural ? Object.values(entry.plural) : [entry.text]
}

function checkGroup(group, report) {
  const { format, source } = group
  const original = group.locales.get(source)
  const noRules = new Set()

  if (!original) report.findings.push({ file: group.files[0], locale: source, key: '', kind: 'no-source', detail: 'source locale "' + source + '" not found; found ' + [...group.locales.keys()].join(', ') })

  for (const [locale, data] of group.locales) {
    const expected = pluralCategories(locale)

    for (const [key, entry] of data.entries) {
      const add = (kind, detail) => report.findings.push({ file: entry.file, locale, key, kind, detail })
      const plurality = (have, zeroAllowed, label) => {
        if (!expected) {
          if (!noRules.has(locale)) report.unchecked.push({ file: entry.file, reason: 'no CLDR plural rules for "' + locale + '", so its plural forms were not checked' })
          noRules.add(locale)

          return
        }

        const missing = expected.filter(c => !have.includes(c))
        const extra = have.filter(c => !expected.includes(c) && !(zeroAllowed && c === 'zero'))

        if (missing.length) add('plural-missing', label + 'missing ' + missing.join(', ') + ' (' + locale + ' needs ' + expected.join(', ') + ')')
        if (extra.length) add('plural-extra', label + locale + ' has no ' + extra.join(', ') + ' form')
      }
      const shown = new Map()
      const analyses = texts(entry).map(text => analyze(text, format, shown))

      for (const result of analyses) {
        if (result.error) add('icu-error', result.error)

        for (const plural of result.icu ? result.icu.plurals : []) {
          if (!plural.ordinal) plurality(plural.categories, false, 'ICU "' + plural.name + '": ')
        }
      }

      if (entry.plural && !entry.ordinal) plurality(Object.keys(entry.plural), format !== 'android', '')
      if (!original || locale === source) continue
      const base = original.entries.get(key)

      if (!base) {
        add('extra-key', 'not in source locale ' + source)
        continue
      }

      if (base.plural && !entry.plural) add('plural-shape', 'source is pluralised, translation is a single string')
      else if (!base.plural && entry.plural && format !== 'xcstrings') add('plural-shape', 'translation is pluralised, source is a single string')
      const baseAnalyses = texts(base).map(text => analyze(text, format, shown))

      if (analyses.some(a => a.error) || baseAnalyses.some(a => a.error)) continue
      const multiset = !base.plural && !entry.plural && !baseAnalyses[0].icu && !analyses[0].icu
      const { missing, extra } = diffTokens(baseAnalyses.flatMap(a => a.tokens), analyses.flatMap(a => a.tokens), multiset)

      const show = tokens => tokens.map(t => shown.get(t) || t).join(' ')

      if (missing.length) add('placeholder-missing', 'dropped ' + show(missing))
      if (extra.length) add('placeholder-extra', 'added ' + show(extra))
    }

    if (!original || locale === source) continue

    for (const key of original.entries.keys()) {
      if (!data.entries.has(key)) report.findings.push({ file: data.files[0], locale, key, kind: 'missing-key', detail: 'present in ' + source + ', missing here' })
    }
  }
}

function check(files, options = {}) {
  const source = options.source || 'en'
  const report = { ok: true, sets: [], findings: [], unchecked: [] }
  const groups = new Map()

  for (const file of files) {
    try {
      const format = formatOf(file)

      if (!format) throw new Unchecked('unsupported file type (expected .yml, .yaml, .xcstrings, .xml or .json)')
      let stat

      try {
        stat = fs.statSync(file)
      } catch (error) {
        throw new Unchecked('cannot read: ' + error.code)
      }

      if (!stat.isFile()) throw new Unchecked('not a file')
      const loaded = load(format, file, source, options)
      const label = format === 'xcstrings' ? format + ':' + file : format

      if (!groups.has(label)) groups.set(label, { format, source: loaded.source, files: [], locales: new Map() })
      const group = groups.get(label)

      group.files.push(file)

      for (const piece of loaded.pieces) {
        if (!group.locales.has(piece.locale)) group.locales.set(piece.locale, { files: [], entries: new Map() })
        const locale = group.locales.get(piece.locale)

        locale.files.push(file)
        for (const [key, entry] of piece.entries) locale.entries.set(key, { ...entry, file })
      }
    } catch (error) {
      report.unchecked.push({ file, reason: error instanceof Unchecked ? error.message : String(error.message || error) })
    }
  }

  for (const group of groups.values()) {
    checkGroup(group, report)
    report.sets.push({ format: group.format, source: group.source, files: group.files, locales: [...group.locales.keys()] })
  }

  report.ok = report.findings.length === 0 && report.unchecked.length === 0

  return report
}

function accent(text) {
  return text.replace(/[A-Za-z]/g, c => ACCENTS[c])
}

function accentOutsideTokens(text, format) {
  let out = ''
  let last = 0

  for (const match of text.matchAll(tokenPattern(format, PROTECTED))) {
    out += accent(text.slice(last, match.index)) + match[0]
    last = match.index + match[0].length
  }

  return out + accent(text.slice(last))
}

function pseudoText(text, format) {
  const value = String(text)

  if (!value || (format === 'android' && /^[@?]/.test(value))) return value
  let body

  if (looksIcu(value, format)) {
    let icu

    try {
      icu = parseIcu(value)
    } catch {
      return value
    }

    body = ''
    let last = 0

    for (const [start, end] of icu.spans) {
      body += value.slice(last, start) + accentOutsideTokens(value.slice(start, end), format)
      last = end
    }

    body += value.slice(last)
  } else {
    body = accentOutsideTokens(value, format)
  }

  const padding = Math.max(0, Math.ceil([...value].length * 1.35) - [...body].length - 2)

  return '[' + body + '·'.repeat(padding) + ']'
}

function pseudoTree(value, format) {
  if (typeof value === 'string') return pseudoText(value, format)
  if (Array.isArray(value)) return value.map(item => pseudoTree(item, format))
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, pseudoTree(item, format)]))

  return value
}

function toYaml(value, indent = '') {
  const scalar = item => (item === null || item === undefined ? '~' : typeof item === 'string' ? JSON.stringify(item) : isObject(item) || Array.isArray(item) ? JSON.stringify(item) : String(item))
  const lines = []

  for (const [key, item] of Object.entries(value)) {
    if (isObject(item) && Object.keys(item).length) {
      lines.push(indent + JSON.stringify(key) + ':')
      lines.push(toYaml(item, indent + '  ').replace(/\n$/, ''))
    } else if (Array.isArray(item) && item.length) {
      lines.push(indent + JSON.stringify(key) + ':')
      for (const element of item) lines.push(indent + '  - ' + scalar(element))
    } else {
      lines.push(indent + JSON.stringify(key) + ': ' + (isObject(item) ? '{}' : Array.isArray(item) ? '[]' : scalar(item)))
    }
  }

  return lines.join('\n') + '\n'
}

function pseudoCatalogNode(node) {
  const out = {}
  const variations = groups => Object.fromEntries(Object.entries(groups).map(([kind, cases]) => [kind, Object.fromEntries(Object.entries(cases).map(([name, sub]) => [name, pseudoCatalogNode(sub)]))]))

  if (node.stringUnit) out.stringUnit = { state: 'translated', value: pseudoText(node.stringUnit.value ?? '', 'xcstrings') }
  if (node.substitutions) out.substitutions = Object.fromEntries(Object.entries(node.substitutions).map(([name, sub]) => [name, sub.variations ? { ...sub, variations: variations(sub.variations) } : { ...sub }]))
  if (node.variations) out.variations = variations(node.variations)

  return out
}

function pseudoAndroid(resources) {
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<resources>']

  for (const resource of resources) {
    if (!resource.translatable) continue

    if (resource.kind === 'string') {
      lines.push('    <string name="' + resource.name + '">' + pseudoText(resource.text, 'android') + '</string>')
      continue
    }

    lines.push('    <' + resource.kind + ' name="' + resource.name + '">')
    for (const item of resource.items) lines.push('        <item' + (item.quantity ? ' quantity="' + item.quantity + '"' : '') + '>' + pseudoText(item.text, 'android') + '</item>')
    lines.push('    </' + resource.kind + '>')
  }

  lines.push('</resources>')

  return lines.join('\n') + '\n'
}

function pseudo(file, options = {}) {
  const format = formatOf(file)
  const source = options.source || 'en'
  const locale = options.locale

  if (!format) throw new Error('unsupported file type: ' + file)
  if (typeof locale !== 'string' || !PSEUDO_LOCALE.test(locale)) throw new Error('--locale must be a locale code such as en-XA')

  if (format === 'rails') {
    const data = readYaml(file, options)

    if (!isObject(data) || !isObject(data[source])) throw new Error('no "' + source + '" locale in ' + file)

    return toYaml({ [locale]: pseudoTree(data[source], 'rails') })
  }

  const text = fs.readFileSync(file, 'utf8')

  if (format === 'android') return pseudoAndroid(parseAndroid(text))
  const data = JSON.parse(text)

  if (format === 'xcstrings') {
    if (!isObject(data) || !isObject(data.strings)) throw new Error('not a String Catalog: ' + file)

    for (const [key, entry] of Object.entries(data.strings)) {
      if (!isObject(entry) || entry.shouldTranslate === false) continue
      entry.localizations = entry.localizations || {}
      entry.localizations[locale] = pseudoCatalogNode(entry.localizations[data.sourceLanguage] || { stringUnit: { value: key } })
    }

    return JSON.stringify(data, null, 2) + '\n'
  }

  if (!jsonLocale(file, source) && isObject(data) && isObject(data[source])) return JSON.stringify({ [locale]: pseudoTree(data[source], 'json') }, null, 2) + '\n'

  return JSON.stringify(pseudoTree(data, 'json'), null, 2) + '\n'
}

function renderText(report) {
  const cell = value => String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const lines = []

  for (const set of report.sets) lines.push(set.format + ': source ' + set.source + ', locales ' + set.locales.join(', ') + ' (' + set.files.length + ' file' + (set.files.length === 1 ? '' : 's') + ')')

  if (report.findings.length) {
    lines.push('', '| Locale | Key | Problem | Detail | File |', '|--------|-----|---------|--------|------|')
    for (const f of report.findings) lines.push('| ' + [f.locale, f.key, f.kind, f.detail, f.file].map(cell).join(' | ') + ' |')
  }

  if (report.unchecked.length) {
    lines.push('', 'Unchecked:')
    for (const u of report.unchecked) lines.push('- ' + u.file + ': ' + u.reason)
  }

  lines.push('', report.ok ? 'No problems found.' : report.findings.length + ' problem(s), ' + report.unchecked.length + ' unchecked file(s).')

  return lines.join('\n') + '\n'
}

function flags(argv) {
  const out = { _: [] }

  for (let n = 0; n < argv.length; n++) {
    const arg = argv[n]
    const match = /^--([a-z]+)(?:=(.*))?$/.exec(arg)

    if (!match) out._.push(arg)
    else if (match[1] === 'json') out.json = true
    else if (match[2] !== undefined) out[match[1]] = match[2]
    else out[match[1]] = argv[++n]
  }

  return out
}

function main(argv, io = process) {
  const [command, ...rest] = argv
  const f = flags(rest)

  try {
    if (command === 'check' && f._.length) {
      const report = check(f._, { source: f.source })

      io.stdout.write(f.json ? JSON.stringify(report, null, 2) + '\n' : renderText(report))

      return report.ok ? 0 : 1
    }

    if (command === 'pseudo' && f._.length === 1) {
      io.stdout.write(pseudo(f._[0], { locale: f.locale, source: f.source }))

      return 0
    }
  } catch (error) {
    io.stderr.write('check: ' + error.message + '\n')

    return 1
  }

  io.stderr.write(USAGE + '\n')

  return 2
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

module.exports = { CATEGORIES, pluralCategories, placeholders, parseIcu, analyze, diffTokens, androidLocale, parseAndroid, check, pseudo, pseudoText, toYaml, renderText, flags, main }
