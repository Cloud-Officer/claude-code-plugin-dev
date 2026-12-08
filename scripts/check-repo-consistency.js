'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { ROOT } = require('./workflow-helpers.js')

const PLUGIN = path.join(ROOT, '.claude-plugin', 'plugin.json')
const MARKETPLACE = path.join(ROOT, '.claude-plugin', 'marketplace.json')
const MCP = path.join(ROOT, '.mcp.json')
const SKILLS = path.join(ROOT, 'skills')
const AGENTS = path.join(ROOT, 'agents')
const WRITE_TOOL = /^(Write|Edit|NotebookEdit|Agent|Workflow)$|^mcp__.*__(add|create|delete|edit|fork|merge|push|request|sub_issue_write|transition|update|issue_write|pull_request_review_write|assign)/
const SEARCH_ONLY_KEYWORDS = new Set(['meta-tags', 'ux-writing', 'tone-of-voice', 'modernization', 'language-migration', 'framework-migration'])
const EXEC_WRAPPERS = new Set(['env', 'gtimeout', 'timeout', 'xargs'])
const SCRIPTED = new Set(['awk', 'find'])
const EXACT_ONLY = new Set(['rm', 'sed'])
const MAX_DESCRIPTION = 1024
const UNSCOPING_TOKEN =/^-|^\d+[smhd]?$|^[A-Za-z_]\w*=/

const errors = []

function fail(message) {
  errors.push(message)
}

function rel(file) {
  return path.relative(ROOT, file)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    fail(rel(file) + ': does not parse — ' + error.message)
    return null
  }
}

function unquote(value) {
  const v = value.trim()

  if (v.startsWith('"') && v.endsWith('"')) return JSON.parse(v)
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")

  return v
}

function frontmatter(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')

  if (lines[0] !== '---') {
    fail(rel(file) + ': no YAML frontmatter')
    return null
  }

  const out = {}

  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') return out

    const field = /^([A-Za-z][\w-]*):[ \t](.*)$/.exec(lines[i])

    if (!field) {
      fail(rel(file) + ':' + (i + 1) + ': frontmatter line is not a single-line "key: value"')
      return null
    }

    out[field[1]] = unquote(field[2])
  }

  fail(rel(file) + ': frontmatter is never closed')
  return null
}

function skillDirs() {
  return fs.readdirSync(SKILLS, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()
}

function filesUnder(dir) {
  const out = []

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)

    if (entry.isDirectory()) out.push(...filesUnder(full))
    else out.push(full)
  }

  return out
}

function splitTools(list) {
  const tools = []
  let depth = 0
  let current = ''

  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      tools.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }

  if (current.trim()) tools.push(current.trim())

  return tools
}

function wildcardGrantProblem(tool) {
  const match = /^Bash\((.*)\)$/s.exec(tool)

  if (!match || !match[1].includes('*')) return null

  const command = match[1]
  const utility = /^[^\s:]*/.exec(command)[0]

  if (EXACT_ONLY.has(utility)) return 'grant ' + utility + ' only as one exact command, with no wildcard'
  if (!EXEC_WRAPPERS.has(utility) && !SCRIPTED.has(utility)) return null

  const scope = command.slice(utility.length, command.indexOf('*')).replace(/:$/, '').trim().split(/\s+/).filter(Boolean)

  if (scope.some(token => !UNSCOPING_TOKEN.test(token))) return null
  if (EXEC_WRAPPERS.has(utility)) return utility + ' would run any command; name the command it wraps before the wildcard'

  return utility + ' would run anything its arguments say; scope it to the documented invocation'
}

function checkGrants(file, field, list) {
  for (const tool of splitTools(list)) {
    const problem = wildcardGrantProblem(tool)

    if (problem) fail(rel(file) + ': ' + field + ' grants ' + tool + ' — ' + problem)
  }
}

function normalize(text) {
  return ' ' + String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '
}

const plugin = readJson(PLUGIN)
const marketplace = readJson(MARKETPLACE)
const mcp = readJson(MCP)

if (plugin && marketplace) {
  const listed = (marketplace.plugins || []).find(entry => entry && entry.name === plugin.name)

  if (!listed) fail('marketplace.json lists no plugin named ' + JSON.stringify(plugin.name))
  else {
    if (listed.description !== plugin.description) {
      fail('manifests disagree on description:\n  plugin.json      ' + JSON.stringify(plugin.description) + '\n  marketplace.json ' + JSON.stringify(listed.description))
    }

    if ('version' in listed) fail('marketplace.json pins plugin version ' + JSON.stringify(listed.version) + '; drop it so updates track commits')
  }
}

if (plugin && 'version' in plugin) fail('plugin.json pins version ' + JSON.stringify(plugin.version) + '; drop it so updates track commits')

if (mcp && (!mcp.mcpServers || typeof mcp.mcpServers !== 'object')) fail('.mcp.json has no mcpServers object')

const skills = skillDirs()

for (const skill of skills) {
  const file = path.join(SKILLS, skill, 'SKILL.md')

  if (!fs.existsSync(file)) {
    fail('skills/' + skill + ': no SKILL.md')
    continue
  }

  const meta = frontmatter(file)

  if (!meta) continue
  if (meta.name !== skill) fail(rel(file) + ': frontmatter name ' + JSON.stringify(meta.name) + ' does not match directory ' + JSON.stringify(skill))
  if (!meta.description) fail(rel(file) + ': frontmatter description is missing or empty')
  else if (meta.description.length > MAX_DESCRIPTION) fail(rel(file) + ': frontmatter description is ' + meta.description.length + ' characters, over the ' + MAX_DESCRIPTION + ' limit')
  if (!meta['allowed-tools']) fail(rel(file) + ': frontmatter allowed-tools is missing or empty')
  else checkGrants(file, 'allowed-tools', meta['allowed-tools'])
}

const agents = fs.existsSync(AGENTS) ? fs.readdirSync(AGENTS).filter(f => f.endsWith('.md')).sort() : []

for (const agent of agents) {
  const file = path.join(AGENTS, agent)
  const meta = frontmatter(file)

  if (!meta) continue
  if (meta.name !== agent.slice(0, -3)) fail(rel(file) + ': frontmatter name ' + JSON.stringify(meta.name) + ' does not match file name')
  if (!meta.description) fail(rel(file) + ': frontmatter description is missing or empty')
  if (!meta.tools) {
    fail(rel(file) + ': frontmatter tools is missing, so the agent would inherit every tool')
    continue
  }

  checkGrants(file, 'tools', meta.tools)

  for (const tool of meta.tools.split(',').map(t => t.trim())) {
    if (WRITE_TOOL.test(tool)) fail(rel(file) + ': read-only agent is granted write tool ' + tool)
    if (tool.includes('*')) fail(rel(file) + ': tool wildcard ' + tool + ' would grant write tools too')
  }
}

const sources = [path.join(ROOT, 'README.md'), ...filesUnder(path.join(ROOT, 'docs')), ...skills.flatMap(skill => filesUnder(path.join(SKILLS, skill))), ...agents.map(agent => path.join(AGENTS, agent))]

for (const file of sources) {
  const text = fs.readFileSync(file, 'utf8')

  for (const [, target] of text.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}(\/[A-Za-z0-9._/-]+)/g)) {
    if (!fs.existsSync(path.join(ROOT, target))) fail(rel(file) + ': ${CLAUDE_PLUGIN_ROOT}' + target + ' does not exist')
  }
}

if (plugin) {
  const described = { ...plugin }

  delete described.keywords

  const corpus = normalize([JSON.stringify(described), JSON.stringify(marketplace), JSON.stringify(mcp), ...skills, ...sources.map(file => fs.readFileSync(file, 'utf8'))].join('\n'))

  const keywords = plugin.keywords || []
  const duplicates = [...new Set(keywords.filter((k, i) => keywords.indexOf(k) !== i))]

  if (duplicates.length) fail('plugin.json keywords repeat ' + duplicates.map(k => JSON.stringify(k)).join(', '))

  for (const keyword of plugin.keywords || []) {
    if (SEARCH_ONLY_KEYWORDS.has(keyword)) continue
    if (!corpus.includes(normalize(keyword))) fail('plugin.json keyword ' + JSON.stringify(keyword) + ' matches no skill, manifest or documentation text')
  }

  for (const keyword of SEARCH_ONLY_KEYWORDS) {
    if (!(plugin.keywords || []).includes(keyword)) fail('SEARCH_ONLY_KEYWORDS lists ' + JSON.stringify(keyword) + ', which plugin.json no longer carries')
  }
}

for (const error of errors) console.error('FAIL ' + error)

if (errors.length) process.exit(1)

console.log('ok   3 manifests parse, agree and pin no plugin version')
console.log('ok   ' + skills.length + ' skills declare name, a description of at most ' + MAX_DESCRIPTION + ' characters and allowed-tools')
console.log('ok   ' + agents.length + ' agents declare name, description and a read-only tools list')
console.log('ok   no skill or agent grants xargs, env, timeout, find or awk unscoped, or rm or sed by wildcard')
console.log('ok   every ${CLAUDE_PLUGIN_ROOT} path resolves')
console.log('ok   ' + (plugin.keywords || []).length + ' keywords are unique and map to live skills or documentation')
