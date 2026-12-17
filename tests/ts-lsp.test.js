'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { choose, LEGACY } = require('../scripts/ts-lsp.js')

const ROOT = path.join(__dirname, '..')
const SCRIPT = path.join(ROOT, 'scripts', 'ts-lsp.js')

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-lsp-')))
}

function fakeTypescript(pkgDir, version, { tsserver }) {
  fs.mkdirSync(path.join(pkgDir, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'typescript', version }))
  fs.writeFileSync(path.join(pkgDir, 'bin', 'tsc'), '#!/usr/bin/env node\n', { mode: 0o755 })
  if (tsserver) fs.writeFileSync(path.join(pkgDir, 'lib', 'tsserver.js'), '')
  return pkgDir
}

function globalInstall(version, opts) {
  const prefix = tmp()
  const pkg = fakeTypescript(path.join(prefix, 'lib', 'node_modules', 'typescript'), version, opts)
  const bin = path.join(prefix, 'bin')
  fs.mkdirSync(bin)
  fs.symlinkSync(path.join(pkg, 'bin', 'tsc'), path.join(bin, 'tsc'))
  return { pkg, bin }
}

function project(version, opts) {
  const dir = tmp()
  const pkg = version ? fakeTypescript(path.join(dir, 'node_modules', 'typescript'), version, opts) : null
  const sub = path.join(dir, 'src')
  fs.mkdirSync(sub)
  return { dir: sub, pkg }
}

const tsgo = pkg => ({ command: 'node', args: [path.join(pkg, 'bin', 'tsc'), '--lsp', '--stdio'] })

test('a global TypeScript 7 without tsserver.js gets its own tsc --lsp --stdio', () => {
  const g = globalInstall('7.0.2', { tsserver: false })
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: g.bin, nodePath: 'node' }), tsgo(g.pkg))
})

test('a global TypeScript 6 with tsserver.js gets typescript-language-server', () => {
  const g = globalInstall('6.0.3', { tsserver: true })
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: g.bin, nodePath: 'node' }), LEGACY)
})

test("the project's own TypeScript wins over the global one, both ways", () => {
  const g7 = globalInstall('7.0.2', { tsserver: false })
  const p5 = project('5.9.3', { tsserver: true })
  assert.deepStrictEqual(choose({ projectDir: p5.dir, pathEnv: g7.bin, nodePath: 'node' }), LEGACY)
  const g6 = globalInstall('6.0.3', { tsserver: true })
  const p7 = project('7.0.2', { tsserver: false })
  assert.deepStrictEqual(choose({ projectDir: p7.dir, pathEnv: g6.bin, nodePath: 'node' }), tsgo(p7.pkg))
})

test('no TypeScript at all, or a tsc that is not the typescript package, falls back to typescript-language-server', () => {
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: '', nodePath: 'node' }), LEGACY)
  const other = tmp()
  fs.writeFileSync(path.join(other, 'tsc'), '#!/bin/sh\n', { mode: 0o755 })
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: other, nodePath: 'node' }), LEGACY)
})

test('a TypeScript older than 7 without tsserver.js keeps typescript-language-server', () => {
  const g = globalInstall('6.0.0-dev', { tsserver: false })
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: g.bin, nodePath: 'node' }), LEGACY)
})

test('on Windows, typescript-language-server runs through node from the npm folder on PATH, never through a shell', () => {
  const prefix = tmp()
  const cli = path.join(prefix, 'node_modules', 'typescript-language-server', 'lib', 'cli.mjs')
  fs.mkdirSync(path.dirname(cli), { recursive: true })
  fs.writeFileSync(cli, '')
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: prefix, nodePath: 'node', platform: 'win32' }), { command: 'node', args: [cli, '--stdio'] })
  assert.deepStrictEqual(choose({ projectDir: project().dir, pathEnv: '', nodePath: 'node', platform: 'win32' }), LEGACY)
})

test('plugin.json starts the TypeScript server through the launcher', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8'))
  const ts = manifest.lspServers.typescript
  assert.strictEqual(ts.command, 'node')
  assert.deepStrictEqual(ts.args, ['${CLAUDE_PLUGIN_ROOT}/scripts/ts-lsp.js'])
  assert.strictEqual(ts.extensionToLanguage['.ts'], 'typescript')
})

test('the launcher runs the chosen server with stdio passed through and its exit code kept', () => {
  const g = globalInstall('7.0.2', { tsserver: false })
  fs.writeFileSync(path.join(g.pkg, 'bin', 'tsc'), '#!/usr/bin/env node\nprocess.stdout.write(process.argv.slice(2).join(" ")); process.exit(3)\n', { mode: 0o755 })
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { PATH: g.bin, CLAUDE_PROJECT_DIR: project().dir } })
  assert.strictEqual(run.stdout, '--lsp --stdio')
  assert.strictEqual(run.status, 3)
})
