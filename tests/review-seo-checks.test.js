'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { describe, it } = require('node:test')

const skill = fs.readFileSync(path.join(__dirname, '..', 'skills', 'review-seo', 'SKILL.md'), 'utf8')

const section = (heading) => {
  const start = skill.indexOf(`\n${heading}\n`)
  assert.ok(start >= 0, `missing section ${heading}`)
  const next = skill.slice(start + heading.length + 2).search(/\n#{2,3} /)
  return next < 0 ? skill.slice(start) : skill.slice(start, start + heading.length + 2 + next)
}

const paragraph = (label) => {
  const start = skill.indexOf(`\n**${label}**`)
  assert.ok(start >= 0, `missing paragraph ${label}`)
  const end = skill.slice(start + 1).search(/\n\n(?:\*\*|#)/)
  return end < 0 ? skill.slice(start) : skill.slice(start, start + 1 + end)
}

const accessibility = section('### 7.3 Accessibility (WCAG 2.2)')
const structuredData = section('### 4.3 Structured data (JSON-LD)')
const sitemap = section('### 4.4 Sitemap')
const checklist = section('## Validation Checklist')

describe('review-seo keyboard pass', () => {
  const keyboard = paragraph('Keyboard pass')

  it('tabs with press_key and reads focus with evaluate_script', () => {
    assert.match(keyboard, /`press_key`/)
    assert.match(keyboard, /`evaluate_script`/)
    assert.match(keyboard, /document\.activeElement/)
  })

  it('presses Tab only and never a key that can submit or toggle', () => {
    assert.match(keyboard, /\*\*`Tab` only\*\*/)
    assert.match(keyboard, /never `Enter`, `Space`/)
  })

  it('compares focused and unfocused outline and box-shadow', () => {
    assert.match(keyboard, /outline/)
    assert.match(keyboard, /box-shadow/)
    assert.match(keyboard, /unfocused/)
  })

  it('stops at a press cap and records reaching it', () => {
    assert.match(keyboard, /after \*\*100 presses\*\*/)
    assert.match(keyboard, /cap reached/)
  })

  it('reports invisible focus, hidden or off-screen focus, and traps', () => {
    assert.match(keyboard, /no visible change/)
    assert.match(keyboard, /focused while hidden or off-screen/)
    assert.match(keyboard, /focus trap/)
  })
})

describe('review-seo reflow check', () => {
  const reflow = paragraph('Reflow at 320 CSS px')

  it('emulates a 320 CSS px viewport and clears it afterwards', () => {
    assert.match(reflow, /`emulate` with viewport `320x640x1`/)
    assert.match(reflow, /`emulate` with no viewport to clear the emulation/)
  })

  it('measures overflow as scrollWidth greater than clientWidth and lists the elements', () => {
    assert.match(reflow, /scrollWidth > document\.documentElement\.clientWidth/)
    assert.match(reflow, /list up to 20 elements/)
  })
})

describe('review-seo dead-control lint', () => {
  const deadControls = (() => {
    const start = accessibility.indexOf('**Dead controls in source**')
    const end = accessibility.indexOf('**Required states**')
    assert.ok(start >= 0 && end > start)
    return accessibility.slice(start, end)
  })()

  it('covers every template type, with multi-line tags', () => {
    assert.match(deadControls, /`multiline: true`/)
    for (const glob of ['erb', 'blade.php', 'twig', 'jsx,tsx', 'vue', 'html']) {
      assert.ok(deadControls.includes(glob), `missing template glob ${glob}`)
    }
  })

  it('flags the four dead-control patterns', () => {
    assert.match(deadControls, /Button with no handler and no `type`/)
    assert.match(deadControls, /`href="#"`/)
    assert.match(deadControls, /`href="javascript:void\(0\)"`/)
    assert.match(deadControls, /`outline: none`[^\n]*no replacement/)
    assert.match(deadControls, /`lorem ipsum`/)
    assert.match(deadControls, /`TODO`/)
  })
})

describe('review-seo required states', () => {
  const states = paragraph('Required states')

  it('checks all five states per form and data view', () => {
    for (const state of ['loading', 'empty', 'error', 'submitting', 'server-error']) {
      assert.ok(states.includes(`**${state}**`), `missing state ${state}`)
    }
  })

  it('never triggers states on a live site', () => {
    assert.match(states, /live-only → N\/A/)
  })
})

describe('review-seo contrast', () => {
  it('takes contrast from computed styles and never parses colour strings', () => {
    assert.match(accessibility, /`oklch\(\)`/)
    assert.match(accessibility, /never parse colour strings/)
  })
})

describe('review-seo whole sitemap', () => {
  it('reads every sitemap URL and follows sitemap indexes', () => {
    assert.match(sitemap, /every `<loc>`/)
    assert.match(sitemap, /`<sitemapindex>`/)
  })

  it('reports click depth over 3, query strings, duplicate slugs and orphans', () => {
    assert.match(sitemap, /Click depth over 3/)
    assert.match(sitemap, /Query-string URLs/)
    assert.match(sitemap, /Duplicate slugs/)
    assert.match(sitemap, /URLs missing from internal links/)
  })

  it('caps and paces the crawl of the live site', () => {
    assert.match(sitemap, /sequential requests only, `GET`\/`HEAD` only, capped at 500 pages/)
  })
})

describe('review-seo site URLs in shell commands', () => {
  const rule = () => paragraph('Site URLs in shell commands.')
  const pattern = () => {
    const found = /`(\^https\?:[^`]+\$)`/.exec(rule())
    assert.ok(found, 'missing URL pattern')
    return new RegExp(found[1])
  }

  it('quotes the sitemap URL and ends the curl options before it', () => {
    assert.ok(sitemap.includes('`curl -sL -- "<sitemap>" | grep -o \'<loc>[^<]*</loc>\'`'))
    assert.doesNotMatch(skill, /curl [^`\n|]*[^"]<[a-z]/)
  })

  it('covers every curl call and the crawl, and reports the URLs it skips', () => {
    assert.match(rule(), /every `curl` call, the sitemap pass and the crawl included/)
    assert.match(rule(), /skip it and list it in the report/)
    assert.match(rule(), /after `--` and in double quotes/)
  })

  it('makes the URL absolute and encoded before the check, so ordinary links are not skipped', () => {
    assert.match(rule(), /decode its entities such as `&amp;`, resolve a relative link against its page[^.]*percent-encode as UTF-8 every character of its path and query that the pattern below refuses[^.]*\. Compare sitemap and link URLs in this form\. It must then match/)
    assert.match(new URL('/à-propos', 'https://example.com/blog/').href, pattern())
  })

  it('accepts ordinary URLs, with query separators and percent escapes', () => {
    for (const url of ['https://example.com/s.xml', 'http://example.com:8080/a-b_c~d/?x=1&y=%20z;k=a+b,c#top', 'https://example.com/@user']) {
      assert.match(url, pattern())
    }
  })

  it('refuses characters the shell acts on inside or outside double quotes, and other schemes', () => {
    for (const url of ['https://x/$(id)', 'https://x/${HOME}', 'https://x/`id`', 'https://x/"', "https://x/'", 'https://x/a b', 'https://x/a\\b', 'https://x/a\nid', 'https://x/a|id', 'https://x/>f', 'file:///etc/passwd', '-o/tmp/x', 'https://', '']) {
      assert.doesNotMatch(url, pattern())
    }
  })
})

describe('review-seo JSON-LD field checks', () => {
  it('checks fields against current Google documentation, not a remembered table', () => {
    assert.match(structuredData, /required and recommended properties on Google's current rich-result documentation/)
    assert.match(structuredData, /`WebSearch`/)
  })

  it('checks ISO 8601 dates, numeric prices and ordered breadcrumbs', () => {
    assert.match(structuredData, /\*\*ISO 8601\*\*/)
    assert.match(structuredData, /\*\*numeric\*\*/)
    assert.match(structuredData, /`BreadcrumbList` items carry `position` values \*\*1, 2, 3…\*\* in order/)
  })

  it('never recommends HowTo and treats FAQ rich results as retired', () => {
    assert.match(structuredData, /Never recommend adding \*\*HowTo\*\* markup/)
    assert.match(structuredData, /never present \*\*FAQ\*\* rich results as available/)
    assert.doesNotMatch(skill, /FAQ\/HowTo/)
  })
})

describe('review-seo validation checklist', () => {
  it('lists each new measured check', () => {
    assert.match(checklist, /JSON-LD per-type required\/recommended fields/)
    assert.match(checklist, /Whole sitemap read/)
    assert.match(checklist, /keyboard pass \(`Tab` only/)
    assert.match(checklist, /dead-control lint/)
    assert.match(checklist, /required states/)
  })
})
