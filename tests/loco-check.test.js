'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { describe, it } = require('node:test')
const loco = require('../skills/loco/scripts/check.js')

const SCRIPT = path.join(__dirname, '..', 'skills', 'loco', 'scripts', 'check.js')
const FIXTURES = path.join(__dirname, 'fixtures', 'loco-check')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'loco-check-'))
const filesOf = dir => fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)).filter(f => fs.statSync(f).isFile()).sort()
const summary = report => report.findings.map(f => [f.locale, f.key, f.kind].join(' ')).sort()
const run = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: env || process.env })
const write = (dir, name, content) => {
  const file = path.join(dir, name)

  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))

  return file
}

describe('fixtures per format', () => {
  for (const format of ['rails', 'json', 'android', 'xcstrings']) {
    it(format + ': a clean catalog reports nothing', () => {
      const report = loco.check(filesOf(path.join(FIXTURES, format, 'clean')))

      assert.deepEqual(report.findings, [])
      assert.deepEqual(report.unchecked, [])
      assert.equal(report.ok, true)
      assert.deepEqual(report.sets[0].locales.sort(), ['en', 'pl'])
    })

    it(format + ': reports the missing key, dropped placeholder, missing Polish few and invalid ICU', () => {
      const report = loco.check(filesOf(path.join(FIXTURES, format, 'broken')))

      assert.equal(report.ok, false)
      assert.deepEqual(summary(report), ['pl farewell missing-key', 'pl greeting placeholder-missing', 'pl invite icu-error', 'pl items plural-missing'])
      const plural = report.findings.find(f => f.kind === 'plural-missing')

      assert.match(plural.detail, /missing few/)
      assert.ok(report.findings.every(f => f.file.includes(path.join(format, 'broken'))))
    })
  }

  it('the CLI exits 0 on a clean set and 1 with a table on a broken one', () => {
    const clean = run(['check', ...filesOf(path.join(FIXTURES, 'json', 'clean'))])
    const broken = run(['check', ...filesOf(path.join(FIXTURES, 'json', 'broken'))])

    assert.equal(clean.status, 0, clean.stderr)
    assert.match(clean.stdout, /No problems found\./)
    assert.equal(broken.status, 1)
    assert.match(broken.stdout, /\| pl \| greeting \| placeholder-missing \| dropped \{\{name\}\} \|/)
    assert.match(broken.stdout, /4 problem\(s\), 0 unchecked file\(s\)\./)
  })

  it('the CLI prints the report as JSON with --json', () => {
    const out = run(['check', '--json', ...filesOf(path.join(FIXTURES, 'android', 'broken'))])
    const report = JSON.parse(out.stdout)

    assert.equal(out.status, 1)
    assert.equal(report.ok, false)
    assert.equal(report.findings.length, 4)
  })
})

describe('placeholders', () => {
  const diff = (format, source, target) => {
    const a = loco.analyze(source, format)
    const b = loco.analyze(target, format)

    return loco.diffTokens(a.tokens, b.tokens, !a.icu && !b.icu)
  }

  it('allows positional arguments to be reordered', () => {
    assert.deepEqual(diff('android', '%1$s sent %2$d files', '%2$d fichiers envoyés par %1$s'), { missing: [], extra: [] })
  })

  it('treats a lone specifier and its positional form alike, but not a swapped order of plain ones', () => {
    assert.deepEqual(diff('xcstrings', 'Hello, %@!', 'Bonjour, %1$@ !'), { missing: [], extra: [] })
    assert.notDeepEqual(diff('android', '%s has %d', '%d a %s'), { missing: [], extra: [] })
  })

  it('ignores an escaped percent', () => {
    assert.deepEqual(loco.placeholders('100%% of %d', 'android'), ['%1$d'])
    assert.deepEqual(diff('android', '100%% done', '100%% fait'), { missing: [], extra: [] })
  })

  it('reads Rails %{name} and %<n>d without mistaking them for HTML', () => {
    assert.deepEqual(loco.placeholders('Hi %{name}, %<count>d new', 'rails'), ['%{name}', '%<count>d'])
    assert.deepEqual(diff('rails', 'Hi %{name}', 'Salut %{nom}'), { missing: ['%{name}'], extra: ['%{nom}'] })
  })

  it('reads i18next {{name}}, ICU {name} and ICU arguments inside plural branches', () => {
    assert.deepEqual(loco.placeholders('Hi {{ name }} and {{- other, uppercase}}', 'json'), ['{{name}}', '{{other}}'])
    const icu = loco.analyze('{count, plural, one {{who} has # file} other {{who} has # files}}', 'json')

    assert.deepEqual([...icu.icu.args].sort(), ['count', 'who'])
    assert.deepEqual(diff('json', 'Hi {name}', 'Salut {name}'), { missing: [], extra: [] })
    assert.deepEqual(diff('json', '{n, plural, one {# by {who}} other {# by {who}}}', '{n, plural, one {#} other {#}}'), { missing: ['{who}'], extra: [] })
  })

  it('flags an added placeholder and a dropped HTML tag', () => {
    assert.deepEqual(diff('android', 'Hi %1$s', 'Salut %1$s %2$s'), { missing: [], extra: ['%2$s'] })
    assert.deepEqual(diff('xcstrings', '<b>Bold</b> text', 'Texte gras'), { missing: ['<b>', '</b>'], extra: [] })
  })

  it('counts a repeated placeholder in plain strings', () => {
    assert.deepEqual(loco.diffTokens(['<b>', '<b>'], ['<b>'], true), { missing: ['<b>'], extra: [] })
  })

  it('reads String Catalog substitutions as placeholders', () => {
    assert.deepEqual(loco.placeholders('%#@files@ in %@', 'xcstrings'), ['%#@files@', '%1$@'])
    assert.deepEqual(loco.placeholders('%arg files', 'xcstrings'), ['%arg'])
  })

  it('reports placeholder differences across plural forms and an added one', () => {
    const dir = tmp()
    const files = [
      write(dir, 'en.json', { items_one: 'One item', items_other: '{{count}} items', note: 'Hi' }),
      write(dir, 'ru.json', { items_one: '{{count}} штука', items_few: '{{count}} штуки', items_many: '{{count}} штук', items_other: '{{count}} штуки', note: 'Привет {{name}}' })
    ]

    assert.deepEqual(summary(loco.check(files)), ['ru note placeholder-extra'])
  })
})

describe('CLDR plural categories', () => {
  const cases = { en: 'one other', fr: 'one many other', ru: 'one few many other', pl: 'one few many other', ar: 'zero one two few many other', ja: 'other', 'pt-BR': 'one many other', zh_Hant: 'other' }

  for (const [locale, categories] of Object.entries(cases)) {
    it(locale + ' needs ' + categories, () => assert.deepEqual(loco.pluralCategories(locale), categories.split(' ')))
  }

  it('knows no rules for an unknown language', () => {
    assert.equal(loco.pluralCategories('qps-ploc'), null)
  })

  it('accepts an extra zero in Rails, but not on Android', () => {
    const dir = tmp()
    const rails = loco.check([write(dir, 'en.yml', 'en:\n  items:\n    zero: "No items"\n    one: "%{count} item"\n    other: "%{count} items"\n')])
    const android = loco.check([write(dir, 'res/values/strings.xml', '<resources><plurals name="items"><item quantity="zero">None</item><item quantity="one">%d item</item><item quantity="other">%d items</item></plurals></resources>')])

    assert.deepEqual(rails.findings, [])
    assert.deepEqual(summary(android), ['en items plural-extra'])
  })

  it('reports a pluralised source that the translation flattened, and extra Japanese forms', () => {
    const dir = tmp()
    const report = loco.check([
      write(dir, 'en.json', { items_one: '{{count}} item', items_other: '{{count}} items' }),
      write(dir, 'de.json', { items: '{{count}} Elemente' }),
      write(dir, 'ja.json', { items_one: '{{count}} 件', items_other: '{{count}} 件' })
    ])

    assert.deepEqual(summary(report), ['de items plural-shape', 'ja items plural-extra'])
  })

  it('marks a locale with no known rules as unchecked instead of clean', () => {
    const dir = tmp()
    const plurals = '<resources><plurals name="items"><item quantity="one">%d</item><item quantity="other">%d</item></plurals></resources>'
    const report = loco.check([write(dir, 'res/values/strings.xml', plurals), write(dir, 'res/values-xx/strings.xml', plurals)])

    assert.equal(report.ok, false)
    assert.deepEqual(report.findings, [])
    assert.match(report.unchecked[0].reason, /no CLDR plural rules for "xx"/)
  })

  it('checks the categories of an ICU plural against the locale', () => {
    const dir = tmp()
    const report = loco.check([
      write(dir, 'en.json', { files: '{n, plural, one {# file} other {# files}}' }),
      write(dir, 'pl.json', { files: '{n, plural, one {# plik} few {# pliki} other {# pliku}}' })
    ])

    assert.deepEqual(summary(report), ['pl files plural-missing'])
    assert.match(report.findings[0].detail, /ICU "n": missing many/)
  })
})

describe('ICU parser', () => {
  it('parses a plural nested inside a select, with offsets, exact cases and quoting', () => {
    const icu = loco.parseIcu("{g, select, female {{n, plural, offset:1 =0 {nobody} one {her and # other} other {'{'her'}' and # others}}} other {them}}")

    assert.deepEqual([...icu.args], ['g', 'n'])
    assert.deepEqual(icu.plurals, [{ name: 'n', ordinal: false, categories: ['one', 'other'] }])
  })

  it('parses simple typed arguments and selectordinal', () => {
    const icu = loco.parseIcu('{d, date, short} {p, number, ::percent} {pos, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}')

    assert.deepEqual([...icu.args], ['d', 'p', 'pos'])
    assert.equal(icu.plurals[0].ordinal, true)
  })

  const invalid = {
    'a plural with no other': '{n, plural, one {# item}}',
    'an unclosed brace': '{n, plural, one {# item} other {# items}',
    'a stray closing brace': 'Hello }',
    'an unknown plural category': '{n, plural, single {x} other {y}}',
    'an unknown argument type': '{n, currency}',
    'an empty argument': 'Hello {}',
    'a missing comma': '{n plural}',
    'a case with no message': '{n, plural, one other {x}}',
    'an offset with no number': '{n, plural, offset: other {x}}',
    'an exact case with no number': '{n, plural, = {x} other {y}}',
    'a missing type': '{n, }',
    'an unclosed simple argument': '{d, date, short'
  }

  for (const [label, text] of Object.entries(invalid)) {
    it('rejects ' + label, () => assert.throws(() => loco.parseIcu(text)))
  }

  it('reports an ICU error instead of comparing placeholders', () => {
    const dir = tmp()
    const report = loco.check([write(dir, 'en.json', { a: 'Hi {name}' }), write(dir, 'fr.json', { a: 'Salut {name' })])

    assert.deepEqual(summary(report), ['fr a icu-error'])
  })
})

describe('pseudo-locale', () => {
  const protectedTokens = (text, format) => loco.placeholders(text, format)

  it('accents and lengthens text by at least 30% without touching placeholders, ICU syntax or HTML', () => {
    const samples = [
      ['json', 'Hello {{name}}, you have <b>new</b> mail'],
      ['json', '{count, plural, one {# file by {who}} other {# files by {who}}}'],
      ['rails', 'Hi %{name}, %<count>d left'],
      ['android', 'Don\\\'t lose %1$s &amp; <![CDATA[<i>%2$d</i>]]>'],
      ['xcstrings', 'Hello, %@! You have %#@files@.'],
      ['json', 'OK']
    ]

    for (const [format, text] of samples) {
      const out = loco.pseudoText(text, format)

      assert.ok([...out].length >= [...text].length * 1.3, out)
      assert.match(out, /[áéîöû]/i)
      assert.deepEqual(protectedTokens(out, format), protectedTokens(text, format))
    }

    const icu = loco.pseudoText('{count, plural, one {# file} other {# files}}', 'json')

    assert.match(icu, /\{count, plural, one \{# ƒîļé\} other \{# ƒîļéš\}\}/)
    assert.match(loco.pseudoText('Don\\\'t &amp; <![CDATA[x]]>', 'android'), /\\'.*&amp;.*<!\[CDATA\[.*\]\]>/)
  })

  it('leaves Android references, empty strings and invalid ICU alone', () => {
    assert.equal(loco.pseudoText('@string/other', 'android'), '@string/other')
    assert.equal(loco.pseudoText('', 'json'), '')
    assert.equal(loco.pseudoText('{n, plural, one {x}}', 'json'), '{n, plural, one {x}}')
  })

  for (const [format, source, target] of [
    ['json', 'json/clean/en.json', 'en-XA.json'],
    ['rails', 'rails/clean/en.yml', 'en-XA.yml'],
    ['android', 'android/clean/values/strings.xml', 'values-en-rXA/strings.xml']
  ]) {
    it(format + ': the pseudo-locale checks clean against its source', () => {
      const dir = tmp()
      const original = path.join(FIXTURES, source)
      const copy = write(dir, format === 'android' ? 'values/strings.xml' : path.basename(original), fs.readFileSync(original, 'utf8'))
      const out = run(['pseudo', '--locale', 'en-XA', original])

      assert.equal(out.status, 0, out.stderr)
      const report = loco.check([copy, write(dir, target, out.stdout)])

      assert.deepEqual(report.findings, [])
      assert.deepEqual(report.sets[0].locales.sort(), ['en', 'en-XA'])
    })
  }

  it('xcstrings: adds the pseudo-locale to every translatable key and checks clean', () => {
    const dir = tmp()
    const catalog = {
      sourceLanguage: 'en',
      strings: {
        'Plain key': {},
        Demo: { shouldTranslate: false },
        files: {
          localizations: {
            en: {
              stringUnit: { state: 'translated', value: '%#@files@ on %@' },
              substitutions: { files: { argNum: 1, formatSpecifier: 'lld', variations: { plural: { one: { stringUnit: { state: 'translated', value: '%arg file' } }, other: { stringUnit: { state: 'translated', value: '%arg files' } } } } } }
            }
          }
        },
        title: { localizations: { en: { variations: { device: { iphone: { stringUnit: { state: 'translated', value: 'Short' } }, mac: { stringUnit: { state: 'translated', value: 'A longer title' } } } } } } }
      }
    }
    const file = write(dir, 'Localizable.xcstrings', catalog)
    const out = run(['pseudo', '--locale', 'en-XA', file])
    const result = JSON.parse(out.stdout)

    assert.equal(result.strings.Demo.localizations, undefined)
    assert.match(result.strings['Plain key'].localizations['en-XA'].stringUnit.value, /^\[Þļáîñ ķéý·*\]$/)
    assert.equal(result.strings.files.localizations['en-XA'].substitutions.files.formatSpecifier, 'lld')
    const pseudoFile = write(dir, 'Pseudo.xcstrings', result)
    const report = loco.check([pseudoFile])

    assert.deepEqual(report.findings, [])
    assert.deepEqual(report.sets[0].locales.sort(), ['en', 'en-XA'])
  })

  it('a multi-locale JSON export gets a pseudo-locale built from its source locale', () => {
    const dir = tmp()
    const file = write(dir, 'export.json', { en: { hi: 'Hi' }, fr: { hi: 'Salut' } })

    assert.deepEqual(JSON.parse(loco.pseudo(file, { locale: 'en-XA' })), { 'en-XA': { hi: '[Ĥî]' } })
  })

  it('refuses a bad locale code, an unknown file type and a YAML file without the source locale', () => {
    const dir = tmp()

    assert.throws(() => loco.pseudo(path.join(FIXTURES, 'json/clean/en.json'), { locale: 'en XA;' }), /--locale/)
    assert.throws(() => loco.pseudo(write(dir, 'a.txt', 'x'), { locale: 'en-XA' }), /unsupported/)
    assert.throws(() => loco.pseudo(write(dir, 'fr.yml', 'fr:\n  a: "b"\n'), { locale: 'en-XA' }), /no "en" locale/)
    assert.throws(() => loco.pseudo(write(dir, 'b.xcstrings', { nope: 1 }), { locale: 'en-XA' }), /not a String Catalog/)
  })

  it('writes YAML that quotes every key and value', () => {
    const yaml = loco.toYaml({ en: { a: 'x: "y"', n: 2, list: ['p', null], empty: {}, none: [] } })

    assert.equal(yaml, ['"en":', '  "a": "x: \\"y\\""', '  "n": 2', '  "list":', '    - "p"', '    - ~', '  "empty": {}', '  "none": []', ''].join('\n'))
  })
})

describe('unchecked files are never reported clean', () => {
  it('reports Rails YAML as unchecked when ruby is not on the PATH', () => {
    const out = run(['check', ...filesOf(path.join(FIXTURES, 'rails', 'clean'))], { PATH: tmp() })

    assert.equal(out.status, 1)
    assert.match(out.stdout, /ruby is not installed/)
    assert.doesNotMatch(out.stdout, /No problems found/)
  })

  it('reports unreadable, unknown and ambiguous files as unchecked', () => {
    const dir = tmp()
    const report = loco.check([
      path.join(dir, 'missing.json'),
      write(dir, 'notes.txt', 'x'),
      write(dir, 'strings/app.json', { a: 'b' }),
      write(dir, 'bad.json', '{'),
      write(dir, 'list.json', '[]'),
      write(dir, 'res/values-night/strings.xml', '<resources/>'),
      write(dir, 'res/values/other.xml', '<foo/>'),
      write(dir, 'x.xcstrings', { strings: {} }),
      write(dir, 'bad.yml', 'en: [\n'),
      write(dir, 'flat.yml', 'title: "x"\n'),
      fs.mkdirSync(path.join(dir, 'folder.json')) || path.join(dir, 'folder.json')
    ])

    assert.equal(report.ok, false)
    assert.equal(report.unchecked.length, 11)
    assert.deepEqual(report.findings, [])
    assert.match(loco.renderText(report), /Unchecked:\n- .*missing\.json: cannot read: ENOENT/)
  })

  it('reports a set whose source locale is absent', () => {
    const dir = tmp()
    const report = loco.check([write(dir, 'fr.json', { a: 'b' })])

    assert.deepEqual(summary(report), ['en  no-source'])
  })

  it('prints usage and exits 2 without a command or files', () => {
    assert.equal(run([]).status, 2)
    assert.equal(run(['check']).status, 2)
    assert.match(run(['pseudo']).stderr, /usage: check\.js/)
  })
})

describe('format details', () => {
  it('maps Android resource folders to locales', () => {
    assert.equal(loco.androidLocale('res/values', 'en'), 'en')
    assert.equal(loco.androidLocale('res/values-pl', 'en'), 'pl')
    assert.equal(loco.androidLocale('res/values-pt-rBR', 'en'), 'pt-BR')
    assert.equal(loco.androidLocale('res/values-es-r419', 'en'), 'es-419')
    assert.equal(loco.androidLocale('res/values-b+sr+Latn', 'en'), 'sr-Latn')
    assert.equal(loco.androidLocale('res/values-night', 'en'), null)
    assert.equal(loco.androidLocale('res/layout', 'en'), null)
  })

  it('reads Android strings, plurals, arrays, comments and skips untranslatable entries', () => {
    const resources = loco.parseAndroid('<resources><!-- <string name="gone">x</string> --><string name="a" translatable="false">A</string><string name="b"/><string-array name="c"><item>One</item><item>Two</item></string-array><string>no name</string></resources>')

    assert.deepEqual(resources.map(r => r.name), ['a', 'b', 'c'])
    assert.equal(resources[0].translatable, false)
    assert.equal(resources[1].text, '')
    assert.deepEqual(resources[2].items.map(i => i.text), ['One', 'Two'])
  })

  it('drops an unterminated Android comment to the end of the file', () => {
    const resources = loco.parseAndroid('<resources><string name="a">A</string><!-- <string name="tail">t</string></resources>')

    assert.deepEqual(resources.map(r => r.name), ['a'])
  })

  it('escapes backslashes before pipes in the text table', () => {
    const text = loco.renderText({ sets: [], unchecked: [], findings: [{ locale: 'fr', key: 'a\\|b', kind: 'missing-key', detail: 'x\\', file: 'f' }] })

    assert.match(text, /\| fr \| a\\\\\\\|b \| missing-key \| x\\\\ \| f \|/)
  })

  it('compares Android string arrays item by item', () => {
    const dir = tmp()
    const report = loco.check([
      write(dir, 'res/values/arrays.xml', '<resources><string-array name="days"><item>Mon</item><item>Tue</item></string-array></resources>'),
      write(dir, 'res/values-fr/arrays.xml', '<resources><string-array name="days"><item>lun.</item></string-array></resources>')
    ])

    assert.deepEqual(summary(report), ['fr days[1] missing-key'])
  })

  it('groups i18next namespaces from locale folders and keeps ordinal keys out of the cardinal check', () => {
    const dir = tmp()
    const report = loco.check([
      write(dir, 'locales/en/common.json', { place_ordinal_one: '{{count}}st', place_ordinal_two: '{{count}}nd', place_ordinal_few: '{{count}}rd', place_ordinal_other: '{{count}}th', nested: { title: 'T' } }),
      write(dir, 'locales/fr/common.json', { place_ordinal_one: '{{count}}er', place_ordinal_other: '{{count}}e', nested: { title: 'T' } })
    ])

    assert.deepEqual(report.findings, [])
    assert.deepEqual(report.sets[0].locales, ['en', 'fr'])
  })

  it('reads String Catalog device variations and substitutions, and a source taken from the key', () => {
    const dir = tmp()
    const report = loco.check([write(dir, 'Localizable.xcstrings', {
      sourceLanguage: 'en',
      strings: {
        'Sign in': { localizations: { de: { stringUnit: { state: 'translated', value: 'Anmelden %@' } } } },
        title: { localizations: { en: { variations: { device: { iphone: { stringUnit: { value: 'T' } } } } }, de: { variations: { device: { mac: { stringUnit: { value: 'T' } } } } } } },
        files: { localizations: { en: { substitutions: { n: { variations: { plural: { one: { stringUnit: { value: '%arg file' } }, other: { stringUnit: { value: '%arg files' } } } } } } }, de: { substitutions: { n: { variations: { plural: { other: { stringUnit: { value: '%arg Dateien' } } } } } } } } },
        count: { localizations: { en: { stringUnit: { value: '%d' } }, de: { variations: { plural: { one: { stringUnit: { value: '%d' } }, other: { stringUnit: { value: '%d' } } } } } } }
      }
    })])

    assert.deepEqual(summary(report), [
      'de Sign in placeholder-extra',
      'de files [substitution:n] plural-missing',
      'de title [device:iphone] missing-key',
      'de title [device:mac] extra-key'
    ])
  })

  it('reads Loco multi-locale JSON exports and Rails arrays', () => {
    const dir = tmp()
    const json = loco.check([write(dir, 'export.json', { en: { a: 'x' }, de: { a: 'y', b: 'z' } })])
    const rails = loco.check([write(dir, 'en.yml', 'en:\n  days: ["Mon", "Tue"]\n  n: 3\n  blank: ~\n'), write(dir, 'de.yml', 'de:\n  days: ["Mo"]\n  n: 3\n')])

    assert.deepEqual(summary(json), ['de b extra-key'])
    assert.deepEqual(summary(rails), ['de days.1 missing-key'])
  })

  it('parses flags in both spellings', () => {
    assert.deepEqual(loco.flags(['a', '--source=fr', '--locale', 'en-XA', '--json']), { _: ['a'], source: 'fr', locale: 'en-XA', json: true })
  })
})
