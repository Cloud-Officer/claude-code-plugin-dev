'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { decide } = require('../hooks/worktree-guard.js')

const SCRIPT = path.join(__dirname, '..', 'hooks', 'worktree-guard.js')
const CWD = '/Users/dev/ugm/pnp-api'
const run = command => decide({ tool_name: 'Bash', cwd: CWD, repoRoot: CWD, tool_input: { command } })
const denied = command => run(command)?.hookSpecificOutput?.permissionDecision === 'deny'
const allAllowed = commands => commands.forEach(c => assert.ok(!denied(c), `should allow: ${c}`))
const allDenied = commands => commands.forEach(c => assert.ok(denied(c), `should deny: ${c}`))

const decideIn = (cwd, command) => decide({ tool_name: 'Bash', cwd, tool_input: { command } })
const reasonOf = result => result.hookSpecificOutput.permissionDecisionReason

function tempRepo(t, name = 'repo') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-guard-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const repo = path.join(dir, name)
  execFileSync('git', ['init', '-q', repo])
  return repo
}

test('denies sibling and absolute worktrees outside the repo', () => {
  assert.ok(denied('git worktree add ../pnp-api-DEV-6735 -b DEV-6735 origin/master'))
  assert.ok(denied('git fetch && git worktree add -q -b DEV-6476-cron ../../pnp-api-DEV-6476-cron origin/master && echo ok'))
  assert.ok(denied('git worktree add /Users/dev/ugm/pnp-api-DEV-6670 -b DEV-6670 origin/master 2>&1 | tail -2'))
  assert.ok(denied('git -C /Users/dev/ugm/pnp-api worktree add "../pnp-api-X" -b X'))
  assert.ok(denied('git worktree add "$WT" -b X origin/master'))
  assert.ok(denied('git worktree add ~/pnp-api-X -b X'))
})

test('denies in-repo-looking paths that escape the repo and quoting tricks', () => {
  assert.ok(denied('git worktree add ../other/.claude/worktrees/X -b X'))
  assert.ok(denied('git worktree add /tmp/.worktrees/X -b X'))
  assert.ok(denied('git "work"tree add ../x'))
  assert.ok(denied('git work\\tree add ../x'))
})

test('allows worktrees under .claude/worktrees or .worktrees', () => {
  assert.ok(!denied('git worktree add .claude/worktrees/DEV-1 -b DEV-1 origin/master'))
  assert.ok(!denied('git worktree add ".worktrees/$BRANCH" -b "$BRANCH" "origin/$DEFAULT_BRANCH"'))
  assert.ok(!denied('git worktree add -b DEV-2 /Users/dev/ugm/pnp-api/.claude/worktrees/DEV-2 origin/master'))
  assert.ok(!denied('git -C /Users/dev/ugm/pnp-api worktree add .claude/worktrees/DEV-3 -b DEV-3'))
})

test('allows any depth below the allowed folders', () => {
  allAllowed([
    'git worktree add .claude/worktrees/feat/x -b feat/x',
    'git worktree add .worktrees/a/b/c',
    'git worktree add .claude/worktrees/a/../b',
    'git worktree add -- .claude/worktrees/x',
    'git worktree add \\\n  .claude/worktrees/x',
  ])
})

test('denies dot-dot escapes, the bare folders and lookalikes', () => {
  allDenied([
    'git worktree add .claude/worktrees/a/../../../../x',
    'git worktree add .claude/worktrees',
    'git worktree add .claude/worktrees/',
    'git worktree add .worktrees/.',
    'git worktree add .claude/worktrees-old/x',
    'git worktree add .claude/x',
    'git worktree add -- ../x',
    'git worktree add ~',
  ])
})

test('resolves variables assigned once earlier in the command', () => {
  allAllowed([
    'W=.claude/worktrees/feat-x; git worktree add -B feat/x $W origin/feat/x',
    'W=.claude/worktrees/feat-x; git worktree add -B feat/x "$W" origin/feat/x',
    'W=.claude/worktrees/feat-x; git worktree add ${W}',
    'W=.claude/worktrees/feat-x\ngit worktree add $W',
    'W=.claude/worktrees/feat-x && git worktree add $W',
    'W=\'.claude/worktrees/feat x\' && git worktree add "$W"',
    'D=.claude/worktrees; B=x; W="$D/$B"; (git worktree add "$W")',
    'A=x W=.claude/worktrees/x; git worktree add $W',
    `R=${CWD}; git -C "$R" worktree add .claude/worktrees/x`,
    'for b in a b; do W=.claude/worktrees/$b; git worktree add $W -b $b; done',
  ])
  allDenied([
    'W=../x; git worktree add $W',
    'B=../../../out; git worktree add .claude/worktrees/$B',
    'S=add; git worktree $S ../x',
    'for b in a b; do W=../$b; git worktree add $W -b $b; done',
  ])
})

test('denies variables whose value is ambiguous', () => {
  const W = 'W=.claude/worktrees/x'
  allDenied([
    `${W}; W=.claude/worktrees/y; git worktree add $W`,
    `${W}; W+=/y; git worktree add $W`,
    `git worktree add $W; ${W}`,
    `${W} git worktree add $W`,
    `(${W}); git worktree add $W`,
    `echo $(${W}); git worktree add $W`,
    `${W} | cat; git worktree add $W`,
    `echo | ${W}; git worktree add $W`,
    `${W} & git worktree add $W`,
    `true ||\n${W}; git worktree add $W`,
    `${W}; read -r W; git worktree add $W`,
    `${W}; while IFS= read -r W; do git worktree add $W; done`,
    'for W in ../a; do git worktree add $W; done',
    `${W}; unset W; git worktree add $W`,
    'W=$W/.claude/worktrees/x; git worktree add $W',
    'E=; git worktree add $E ../out',
    'E=; git worktree add "$E" .claude/worktrees/x',
    'W=".claude/worktrees/a b"; git worktree add $W',
    `${W}; git worktree add '$W'`,
    `${W}; git worktree add \\$W`,
  ])
})

test('resolves the repository root substitution', () => {
  allAllowed([
    'git worktree add "$(git rev-parse --show-toplevel)/.claude/worktrees/feat-x"',
    'git worktree add $(git rev-parse --show-toplevel)/.claude/worktrees/feat-x',
    'git worktree add `git rev-parse --show-toplevel`/.claude/worktrees/feat-x',
    'ROOT=$(git rev-parse --show-toplevel); W="$ROOT/.claude/worktrees/x"; git worktree add "$W"',
  ])
  allDenied([
    'git worktree add "$(git rev-parse --show-toplevel)/../x"',
    'git worktree add "$(git rev-parse --show-toplevel)-x"',
    "git worktree add '$(git rev-parse --show-toplevel)/.claude/worktrees/x'",
  ])
})

test('accepts values it cannot know only after an allowed folder', () => {
  allAllowed([
    'for b in a b; do git worktree add .claude/worktrees/$b -b $b; done',
    'B=$(gh pr view 1 --json headRefName -q .headRefName); git worktree add ".worktrees/$B"',
    'git worktree add .claude/worktrees/fix-$N',
    'git worktree add .claude/worktrees/$1',
    'git worktree add .claude/worktrees/$(echo $B | tr / -)',
    'git worktree add ".claude/worktrees/$(echo "$B" | tr \'/\' -)"',
    'git worktree add ".claude/worktrees/$(echo `echo b` ${B:-c} $(date) \\) (d))"',
    'git worktree add ".claude/worktrees/${B//\\//-}"',
  ])
  allDenied([
    'git worktree add .claude/worktrees/$B/../../x',
    'git worktree add .claude/worktrees/$B/..',
    'git worktree add .claude/worktrees$B/x',
    'git worktree add $B/.claude/worktrees/x',
    'git worktree add $B/../.claude/worktrees/x',
    'git worktree add ../$B',
    'git worktree add $(mktemp -d)',
    'git worktree add "$(mktemp -d)/.claude/worktrees/x"',
  ])
})

test('scans subshells, unquoted substitutions and unterminated expansions', () => {
  allDenied([
    '(git worktree add ../x)',
    'x=$(git worktree add ../x)',
    'x=`git worktree add ../x`',
    'x="$(git worktree add ../x)"',
    'OUT="$(git worktree add ../x -b x 2>&1)"; echo "$OUT"',
    'W=../x; echo $(git worktree add $W)',
    'echo $(git worktree add ../x',
    'echo ${A; git worktree add ../x',
    'echo $(echo ${a; git worktree add ../x',
    'echo a) b; git worktree add ../x',
  ])
  allAllowed(['git worktree add', 'git worktree add --'])
})

test('accepts the paths its own refusal recommends', t => {
  for (const name of ['repo', 'my repo']) {
    const repo = tempRepo(t, name)
    const reason = reasonOf(decideIn(repo, 'git worktree add ../x -b feat/x'))
    const paths = [...reason.matchAll(/"([^"]*<branch>)"/g)].map(m => m[1].replace('<branch>', 'feat-x'))

    assert.strictEqual(paths.length, 2)
    for (const p of paths) {
      assert.ok(path.isAbsolute(p))
      assert.strictEqual(decideIn(repo, `git worktree add "${p}" -b feat/x`), null)
    }
  }
})

test('recommends a path in the repository the command targets', t => {
  const repo = tempRepo(t)
  const other = tempRepo(t)
  const reason = reasonOf(decideIn(repo, `git -C ${other} worktree add ../x`))
  assert.ok(reason.includes(`"${fs.realpathSync(other)}/.claude/worktrees/<branch>"`))
})

test('resolves an unknown -C folder against the current folder', t => {
  const repo = tempRepo(t)
  assert.strictEqual(decideIn(repo, 'git -C "$REPO_ROOT" worktree add .claude/worktrees/x'), null)
  assert.ok(decideIn(repo, 'git -C "$REPO_ROOT" worktree add ../x'))
})

test('follows symlinks before checking the path', t => {
  const repo = tempRepo(t)
  const link = path.join(path.dirname(repo), 'link')
  fs.symlinkSync(repo, link)
  fs.mkdirSync(path.join(repo, '.claude/worktrees'), { recursive: true })
  fs.symlinkSync(path.dirname(repo), path.join(repo, '.claude/worktrees/out'))

  assert.strictEqual(decideIn(repo, `git worktree add ${link}/.claude/worktrees/x`), null)
  assert.ok(decideIn(repo, 'git worktree add .claude/worktrees/out/x'))
  assert.ok(decideIn(repo, 'git worktree add .claude/worktrees/out/$B'))
  assert.ok(decideIn(repo, 'git worktree add .claude/worktrees/out/../x'))
})

test('ignores other commands and tools', () => {
  assert.strictEqual(run('git worktree list --porcelain'), null)
  assert.strictEqual(run('git worktree remove ../pnp-api-DEV-1'), null)
  assert.strictEqual(run('echo "git worktree add ../x"'), null)
  assert.strictEqual(decide({ tool_name: 'Read', tool_input: { file_path: '/x' } }), null)
})

test('runs as a hook: deny JSON on stdout, exit 0, silent on bad input', () => {
  const deny = spawnSync('node', [SCRIPT], { input: JSON.stringify({ tool_name: 'Bash', cwd: CWD, tool_input: { command: 'git worktree add ../x' } }) })
  assert.strictEqual(deny.status, 0)
  assert.strictEqual(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny')

  const junk = spawnSync('node', [SCRIPT], { input: 'not json' })
  assert.strictEqual(junk.status, 0)
  assert.strictEqual(junk.stdout.length, 0)
})

test('finds the real repository root when run as a hook from a subfolder', t => {
  const cwd = path.join(tempRepo(t), 'sub')
  fs.mkdirSync(cwd)
  const hook = command => spawnSync('node', [SCRIPT], { input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' }).stdout

  assert.strictEqual(hook('R=$(git rev-parse --show-toplevel); git worktree add "$R/.claude/worktrees/feat/x"'), '')
  assert.strictEqual(JSON.parse(hook('git worktree add .claude/worktrees/x')).hookSpecificOutput.permissionDecision, 'deny')
})

test('reads an assignment that has a comment, a redirect or an export', () => {
  allAllowed([
    'W=.claude/worktrees/x # new worktree\ngit worktree add "$W"',
    'W=.claude/worktrees/x 2>/dev/null; git worktree add "$W"',
    'export W=.claude/worktrees/x; git worktree add "$W"',
    'W=.claude/worktrees/x; export W; git worktree add "$W"',
    'git worktree add > "$LOG" 2>&1 .claude/worktrees/x',
  ])
  allDenied([
    'W=.claude/worktrees/x; W=../out 2>/dev/null; git worktree add "$W"',
    'W=.claude/worktrees/x; export W=../out; git worktree add "$W"',
    'git worktree add > .claude/worktrees/log ../x',
    'git worktree add ../x>/dev/null',
  ])
})

test('resolves the repository root substitution when its errors are silenced', () => {
  allAllowed(['ROOT=$(git rev-parse --show-toplevel 2>/dev/null); git worktree add "$ROOT/.claude/worktrees/x"'])
  allDenied(['ROOT=$(git rev-parse --show-toplevel || echo /tmp); git worktree add "$ROOT/.claude/worktrees/x"'])
})

test('skips comments and heredoc text', () => {
  allAllowed([
    "cat > notes.md <<'EOF'\ngit worktree add ../x\nEOF",
    'git commit -m "$(cat <<\'EOF\'\ngit worktree add ../x\nEOF\n)"',
    '# git worktree add ../x',
    'git commit -m "$(cat <<\'EOF\'\nDon\'t run `git worktree add ../x` or "git worktree add ../y"\nEOF\n)"',
    "# Don't forget the notes\ncat > notes.md <<'EOF'\ngit worktree add ../x\nEOF",
    'cat <<-EOF\n\tgit worktree add ../x\n\tEOF',
    'X=$(cat <<< word # it\'s fine\n)\ngit worktree add .claude/worktrees/x',
  ])
  allDenied([
    "# Don't touch the main checkout\ngit worktree add ../x",
    'git worktree add ../x#1',
    "cat <<'EOF'\ntext\nEOF\ngit worktree add ../x",
    'git commit -m "$(cat <<\'EOF\'\nDon\'t\nEOF\n)"; git worktree add ../x',
    'X=$(cat <<\'EOF\'\nDon\'t\nEOF\ngit worktree add ../x\n)',
    'cat <<< word\ngit worktree add ../x',
  ])
})

test('expands the home folder only when it is not quoted', () => {
  const home = os.homedir()
  const inHome = command => decide({ tool_name: 'Bash', cwd: home, repoRoot: home, tool_input: { command } })

  assert.strictEqual(inHome('git worktree add ~/.claude/worktrees/x'), null)
  assert.strictEqual(inHome('W=~/.claude/worktrees/x; git worktree add "$W"'), null)
  assert.strictEqual(inHome('git -C ~ worktree add .claude/worktrees/x'), null)
  assert.ok(inHome('git worktree add "~/.claude/worktrees/x"'))
  assert.ok(inHome('W="~/.claude/worktrees/x"; git worktree add "$W"'))
  assert.ok(!reasonOf(inHome('git -C ~ worktree add ../x')).includes('~'))
})

test('judges a relative path on its own when the folder git runs in is unknown', t => {
  const repo = tempRepo(t)
  const sub = path.join(repo, 'src')
  fs.mkdirSync(sub)

  for (const prefix of ['R=$(pick); git -C "$R"', 'cd "$R" && git', `cd ${repo} && git`, 'cd .. && git -C app']) {
    assert.strictEqual(decideIn(sub, `${prefix} worktree add .claude/worktrees/x`), null, prefix)
    for (const target of ['../x', '../.claude/worktrees/x', '.claude/worktrees/../../../x', '$B/.claude/worktrees/x']) {
      assert.ok(decideIn(sub, `${prefix} worktree add ${target}`), prefix + ' ' + target)
    }
  }
  assert.ok(decideIn(sub, '(cd "$R"); git worktree add .claude/worktrees/x'))
})

test('recommends a relative path when the command changes folder', t => {
  const workspace = path.dirname(tempRepo(t, 'app'))
  const reason = reasonOf(decideIn(workspace, 'cd app && git worktree add ../app-x -b x'))

  assert.ok(reason.includes('from the root of the repository: ".claude/worktrees/<branch>"'))
  assert.ok(!reason.includes(workspace))
  assert.strictEqual(decideIn(workspace, 'cd app && git worktree add ".claude/worktrees/x" -b x'), null)
  assert.strictEqual(decideIn(workspace, `cd app && git worktree add ${workspace}/app/.claude/worktrees/x`), null)
  assert.ok(decideIn(workspace, `cd app && git worktree add ${workspace}/app/.claude/worktrees/../../../x`))
  assert.ok(decideIn(workspace, `cd app && git worktree add ${workspace}/other/.claude/worktrees/x`))
})

test('accepts a repository whose .claude is a link', t => {
  const repo = tempRepo(t)
  const dotfiles = path.join(path.dirname(repo), 'dotfiles')
  fs.mkdirSync(dotfiles)
  fs.symlinkSync(dotfiles, path.join(repo, '.claude'))

  assert.strictEqual(decideIn(repo, 'git worktree add .claude/worktrees/x'), null)
  assert.strictEqual(decideIn(repo, `git worktree add "${repo}/.claude/worktrees/x"`), null)
  assert.ok(decideIn(repo, 'git worktree add .claude/x'))
})

test('recommends the main checkout from inside a worktree', t => {
  const repo = tempRepo(t)
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' })
  git('commit', '-q', '--allow-empty', '-m', 'c')
  git('worktree', 'add', '-q', '.claude/worktrees/a')
  const inside = path.join(repo, '.claude/worktrees/a')

  assert.strictEqual(decideIn(inside, `git worktree add ${repo}/.claude/worktrees/b`), null)
  assert.ok(reasonOf(decideIn(inside, 'git worktree add ../../../../b')).includes(`"${fs.realpathSync(repo)}/.claude/worktrees/<branch>"`))
})
