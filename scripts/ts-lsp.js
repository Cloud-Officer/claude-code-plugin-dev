#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

const LEGACY = { command: 'typescript-language-server', args: ['--stdio'] }

function readPackage(dir, fsApi) {
  try {
    const pkg = JSON.parse(fsApi.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return pkg && pkg.name === 'typescript' ? { dir, version: String(pkg.version || '') } : null
  } catch {
    return null
  }
}

function projectTypescript(start, fsApi) {
  let dir = path.resolve(start)
  for (;;) {
    const found = readPackage(path.join(dir, 'node_modules', 'typescript'), fsApi)
    if (found) return found
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function pathTypescript(pathEnv, fsApi) {
  const names = process.platform === 'win32' ? ['tsc.cmd', 'tsc'] : ['tsc']
  for (const dir of String(pathEnv || '').split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      let real
      try {
        real = fsApi.realpathSync(path.join(dir, name))
      } catch {
        continue
      }
      const found = readPackage(path.dirname(path.dirname(real)), fsApi)
      if (found) return found
    }
  }
  return null
}

function legacy(pathEnv, fsApi, platform, nodePath) {
  if (platform !== 'win32') return LEGACY
  for (const dir of String(pathEnv || '').split(path.delimiter).filter(Boolean)) {
    const cli = path.join(dir, 'node_modules', 'typescript-language-server', 'lib', 'cli.mjs')
    if (fsApi.existsSync(cli)) return { command: nodePath, args: [cli, '--stdio'] }
  }
  return LEGACY
}

function choose({ projectDir, pathEnv, fsApi = fs, nodePath = process.execPath, platform = process.platform }) {
  const ts = projectTypescript(projectDir, fsApi) || pathTypescript(pathEnv, fsApi)
  if (!ts || fsApi.existsSync(path.join(ts.dir, 'lib', 'tsserver.js'))) return legacy(pathEnv, fsApi, platform, nodePath)
  const major = Number.parseInt(ts.version, 10)
  if (!(major >= 7)) return legacy(pathEnv, fsApi, platform, nodePath)
  return { command: nodePath, args: [path.join(ts.dir, 'bin', 'tsc'), '--lsp', '--stdio'] }
}

function main() {
  const server = choose({ projectDir: process.env.CLAUDE_PROJECT_DIR || process.cwd(), pathEnv: process.env.PATH })
  const child = spawn(server.command, server.args, { stdio: 'inherit' })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
  child.on('error', err => {
    process.stderr.write('co-dev ts-lsp: cannot start ' + server.command + ': ' + err.message + '\n')
    process.exit(1)
  })
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 1))
}

if (require.main === module) main()

module.exports = { choose, LEGACY }
