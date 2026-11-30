'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { decide, runners, hasTimeoutBinary } = require('../hooks/run-guard.js')

const run = (command, env = {}, timeoutAvailable = true) => decide({ tool_name: 'Bash', tool_input: { command } }, { env, timeoutAvailable })
const reason = (...args) => run(...args)?.hookSpecificOutput?.permissionDecisionReason ?? null
const allowed = command => assert.strictEqual(reason(command), null, command)
const denied = (command, match) => assert.match(reason(command) ?? 'ALLOWED', match, command)
const T = 'timeout -k 10 300 '

test('denies the command that hung for 20 minutes', () => {
  const suite = 'bin/rails test test/controllers test/models'
  const r = reason(suite + ' 2>&1 | grep -m3 -A6 "Error:\\|Failure:"; echo; ' + suite + ' 2>&1 | tail -3')
  assert.match(r, /closes the pipe/)
  assert.match(r, /no hard time limit/)
  assert.match(r, /more than once/)
  assert.match(r, /timeout -k 10 300/)
})

test('denies pipes that close early', () => {
  for (const sink of ['head', 'head -8', 'grep -m1 x', 'grep -qE x', 'grep -Eqm1 x', 'grep --max-count=2 x', 'rg -q x', 'tee log | head -1', 'sed 10q', "sed -n '/x/{p;q}'", "awk '/x/{print; exit}'"]) {
    denied(T + 'rspec 2>&1 | ' + sink, /closes the pipe/)
  }
  denied('(cd x && ' + T + 'npm test) | head -3', /closes the pipe/)
  denied('{ ' + T + 'npm test; } | head -3', /closes the pipe/)
  denied('X=$(' + T + 'npm test | head -3)', /closes the pipe/)
})

test('allows sinks that read to the end', () => {
  for (const sink of ['tail -20', 'grep -E "fail|pass"', 'grep -A6 -i fail', 'cat', 'tee log', "sed 's/ q/x/'", "sed -n '1,40p'", "awk '{print}'"]) {
    allowed(T + 'rspec 2>&1 | ' + sink)
  }
  allowed(T + 'rspec > log 2>&1; echo rc=$?; head -20 log; grep -m3 x log')
  allowed('cat files | head -3; ' + T + 'rspec')
})

test('requires a hard timeout on every runner', () => {
  for (const c of ['bin/rails test', 'rails test:system', 'bundle exec rspec', 'bundle exec rake test', 'vendor/bin/phpunit', 'php -d memory_limit=1G vendor/bin/phpunit', 'php artisan test', './vendor/bin/pest', 'pytest', 'python3 -m pytest', 'npx jest', 'npx --yes vitest run', 'npm test', 'npm run test:unit', 'yarn test', 'pnpm exec jest', 'node --test tests/', 'go test ./...', 'dotnet test', 'npx playwright test', 'linters', 'swift test', 'xcodebuild -scheme A test', './gradlew :app:test', 'RAILS_ENV=test PARALLEL_WORKERS=4 bin/rails test', 'env A=b rspec', 'uv run pytest', 'if rspec; then echo ok; fi', 'cd x && rspec', "bash -c 'rspec'"]) {
    denied(c, /no hard time limit/)
  }
  denied('timeout 300 rspec', /no `-k`/)
  denied('timeout -k 10 0 rspec', /no limit/)
})

test('covers other runners, linters, builds and scripts', () => {
  for (const c of ['cargo test', 'cargo clippy -- -D warnings', 'mvn -q verify', './mvnw test', 'make test', 'make -j8 check', 'cmake --build build', 'ctest --test-dir build', 'vendor/bin/behat', 'tox', 'mix test', 'coverage run -m unittest discover', 'python -m coverage run -m pytest', 'npm run build', 'npm run lint:fix', 'tsc --noEmit', 'npx next build', 'docker build -t x .', 'docker compose build', 'dotnet build', 'rubocop', 'npx eslint .', 'ruff check', 'swiftlint lint --strict', 'golangci-lint run', 'semgrep scan', 'trivy fs .', 'bundle exec brakeman', './script/test.sh', 'bash script/test.sh', 'bin/ci', 'sh ./run-tests.sh']) denied(c, /no hard time limit/)
})

test('looks inside containers, xargs and version managers', () => {
  for (const c of ['docker compose exec app rspec', 'docker compose -f a.yml exec -T -e A=b app bundle exec rspec', 'docker-compose run --rm web npm test', 'docker exec -it web pytest', 'docker run --rm -v a:b image go test ./...', 'find . | xargs rspec', 'ls | xargs -n 5 -P 2 phpunit', 'rbenv exec rspec', 'direnv exec . npm test']) denied(c, /no hard time limit/)
  denied(T + 'docker compose exec app rspec | head', /closes the pipe/)
  for (const c of ['docker compose up -d', 'docker compose exec app bash', 'docker ps', 'docker run --rm hello', 'docker exec web', 'find . | xargs grep x', 'bash', 'bash script/deploy.sh', 'direnv allow']) allowed(c)
})

test('leaves linters on named files and unrelated subcommands alone', () => {
  for (const c of ['rubocop app/a.rb', 'rubocop $FILES', 'flake8 "$F"', 'npx eslint src/a.ts', 'ruff check a.py', 'cargo add x', 'mvn dependency:tree', 'make clean', 'cmake -S . -B build', 'coverage report', 'next dev', 'mix deps.get', 'git log -- bin/ci', 'cat script/test.sh']) allowed(c)
})

test('accepts every spelling of a hard timeout', () => {
  for (const t of ['timeout -k 10 300', 'gtimeout -k10 5m', 'timeout --kill-after=10 300s', 'timeout -s KILL 300', 'timeout --signal=9 300', '/opt/homebrew/bin/timeout -v -k 5 60', 'A=1 timeout -k 5 "$T"']) allowed(t + ' rspec')
  allowed("timeout -k 10 300 bash -c 'cd x && rspec | tail -3'")
  allowed(T + 'env A=b bundle exec rspec')
})

test('caps the limit by runner kind and honours the override', () => {
  denied('timeout -k 10 301 rspec', /over the 300s maximum/)
  denied('timeout -k 10 20m ./gradlew test', /over the 900s maximum/)
  allowed('timeout -k 10 900 ./gradlew test')
  allowed('timeout -k 10 15m xcodebuild test -scheme A')
  assert.strictEqual(reason('timeout -k 10 1200 rspec', { CO_DEV_RUN_GUARD_MAX: '1800' }), null)
  assert.match(reason('timeout -k 10 301 rspec', { CO_DEV_RUN_GUARD_MAX: 'abc' }), /300s maximum/)
})

test('denies the same suite twice unless something could have changed', () => {
  denied(T + 'npm test; ' + T + 'npm test', /more than once/)
  allowed(T + 'npm test; git stash -u; ' + T + 'npm test')
  allowed(T + 'rspec spec/a_spec.rb:3; ' + T + 'rspec spec/a_spec.rb:3')
  allowed(T + 'npm test; ' + T + 'linters')
})

test('ignores text that only mentions a runner', () => {
  for (const c of ['git commit -m "run npm test | head"', "git commit -F - <<'EOF'\nnpm test | head -1\nEOF", 'echo rspec', 'grep -rn "bin/rails test" . | head', 'which linters', 'gh workflow run test', '# npm test\nls', 'cat rspec.log | head', 'ls # rspec', "cat <<-EOF\n\tnpm test\n\tEOF\necho ok"]) allowed(c)
  denied("cat > f <<'EOF'\nx\nEOF\nnpm test", /no hard time limit/)
})

test('ignores non-run invocations of the same tools', () => {
  for (const c of ['rspec --version', 'npm install', 'npm run dev', 'go build ./...', 'rails db:migrate', 'rake db:seed', 'xcodebuild -list', './gradlew --stop', './gradlew tasks', './gradlew :app:dependencies', 'swift package resolve', 'python3 script.py', 'node index.js', 'php script.php', 'ruby script.rb', 'dotnet --info']) allowed(c)
})

test('fails open and never asks for a missing binary', () => {
  assert.strictEqual(run('npm test', {}, false), null)
  assert.match(reason('npm test | head', {}, false), /closes the pipe/)
  assert.strictEqual(run('npm test "unclosed'), null)
  assert.strictEqual(run(undefined), null)
  assert.strictEqual(run('npm test', { CO_DEV_RUN_GUARD: 'OFF' }), null)
  assert.strictEqual(decide({ tool_name: 'Read' }), null)
  assert.strictEqual(decide(null), null)
  assert.deepStrictEqual(runners(null), [])
})

test('finds timeout or gtimeout on the path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-guard-'))
  assert.strictEqual(hasTimeoutBinary({ PATH: dir }), false)
  assert.strictEqual(hasTimeoutBinary({}), false)
  fs.writeFileSync(path.join(dir, 'gtimeout'), '')
  assert.strictEqual(hasTimeoutBinary({ PATH: '/nonexistent:' + dir }), true)
  fs.rmSync(dir, { recursive: true })
})

test('runs as a hook: deny JSON on stdout, exit 0, silent on bad input', () => {
  const script = path.join(__dirname, '..', 'hooks', 'run-guard.js')
  const deny = spawnSync('node', [script], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'npm test | head' } }), env: { ...process.env, CO_DEV_RUN_GUARD: '' } })
  assert.strictEqual(deny.status, 0)
  assert.strictEqual(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny')
  const junk = spawnSync('node', [script], { input: 'not json' })
  assert.deepStrictEqual([junk.status, junk.stdout.toString()], [0, ''])
})
