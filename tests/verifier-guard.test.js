'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { describe, it } = require('node:test')
const { decide } = require('../hooks/verifier-guard.js')

const ROOT = path.join(__dirname, '..')
const AGENT = 'co-dev:resolved-issue-verifier'

const call = (tool_name, tool_input = {}, agent_type = AGENT) => decide({ tool_name, tool_input, agent_type })
const reason = command => call('Bash', { command })?.hookSpecificOutput?.permissionDecisionReason ?? null
const allowed = command => assert.equal(reason(command), null, command)
const denied = command => assert.match(reason(command) ?? 'ALLOWED', /verifier is read-only/, command)

describe('verifier guard scope', () => {
  it('ignores the main session and other agents', () => {
    assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'gh issue close 1' } }), null)
    assert.equal(call('Bash', { command: 'gh issue close 1' }, 'general-purpose'), null)
    assert.equal(call('mcp__github__add_issue_comment', {}, 'Explore'), null)
  })

  it('applies to the bare agent name too', () => {
    assert.ok(call('Bash', { command: 'gh issue close 1' }, 'resolved-issue-verifier'))
  })

  it('applies to the review-pr finding verifier', () => {
    assert.ok(call('Bash', { command: 'gh pr merge 1' }, 'co-dev:review-finding-verifier'))
    assert.equal(call('Bash', { command: 'git show abc123:src/a.js' }, 'co-dev:review-finding-verifier'), null)
  })

  it('does not apply to a look-alike agent name', () => {
    assert.equal(call('Bash', { command: 'gh issue close 1' }, 'co-dev:resolved-issue-verifier-x'), null)
  })

  it('tolerates a missing tool input', () => {
    assert.ok(decide({ tool_name: 'Bash', agent_type: AGENT }))
  })
})

describe('verifier guard tools', () => {
  it('allows the read tools', () => {
    for (const tool of ['Read', 'Grep', 'Glob', 'ToolSearch', 'StructuredOutput']) assert.equal(call(tool), null, tool)
  })

  it('denies file writes', () => {
    for (const tool of ['Write', 'Edit', 'NotebookEdit']) assert.ok(call(tool), tool)
  })

  it('allows read-only MCP operations', () => {
    for (const tool of ['mcp__github__issue_read', 'mcp__github__pull_request_read', 'mcp__github__get_commit', 'mcp__plugin_co-dev_github__list_commits', 'mcp__github__search_code', 'mcp__atlassian__getJiraIssue', 'mcp__atlassian__searchJiraIssuesUsingJql', 'mcp__atlassian__fetch']) {
      assert.equal(call(tool), null, tool)
    }
  })

  it('denies MCP writes', () => {
    for (const tool of ['mcp__github__add_issue_comment', 'mcp__github__issue_write', 'mcp__plugin_co-dev_github__issue_write', 'mcp__github__update_pull_request', 'mcp__atlassian__addCommentToJiraIssue', 'mcp__atlassian__transitionJiraIssue', 'mcp__atlassian__editJiraIssue', 'mcp__slack__slack_send_message', 'mcp__github__getaway']) {
      assert.match(call(tool).hookSpecificOutput.permissionDecisionReason, /is blocked/, tool)
    }
  })
})

describe('verifier guard bash', () => {
  it('allows read-only git, gh and jira commands', () => {
    for (const command of [
      'git log --oneline abc123..HEAD -- src/a.js',
      'git show abc123:src/a.js',
      'git diff HEAD~1 -- src',
      'git blame -L 10,20 src/a.js',
      "git grep -n 'old pattern'",
      'gh pr view 12 --repo o/r --json files,mergeCommit',
      'gh pr diff 12 --repo o/r',
      'gh issue view 4 --json closedByPullRequestsReferences',
      'gh search prs --repo o/r fix',
      'gh api repos/o/r/pulls/12/files',
      'gh api -X GET repos/o/r/issues',
      'gh api --method=get repos/o/r/issues',
      'jira issue view DEV-1 --plain',
    ]) allowed(command)
  })

  it('allows plain readers joined, piped and chained after cd', () => {
    allowed('cd /repo && git log -5 --format=%H')
    allowed("gh pr view 1 --json files | jq '.files[] | select(.additions > 3) | .path'")
    allowed('grep -rn "needle" src tests 2>/dev/null | sort | uniq -c')
    allowed('find src -name "*.test.js" -type f; wc -l src/a.js')
    allowed('cat a.js 2>&1 | tail -20')
    allowed("rg -n 'foo' src")
  })

  it('denies tracker writes', () => {
    for (const command of [
      'gh issue close 4',
      'gh issue comment 4 --body x',
      'gh issue edit 4 --add-assignee me',
      'gh pr merge 12',
      'gh api -X POST repos/o/r/issues/4/comments',
      'gh api -XPATCH repos/o/r/issues/4',
      'gh api repos/o/r/issues/4/comments -f body=x',
      'gh api repos/o/r/issues/4 --raw-field state=closed',
      'gh api graphql -F query=@q.graphql',
      'gh api repos/o/r/issues --input body.json',
      'jira issue move DEV-1 Done',
      'jira issue comment add DEV-1 x',
      'jira',
      'gh',
    ]) denied(command)
  })

  it('denies commands hidden behind chaining, substitution or redirects', () => {
    for (const command of [
      'git log; gh issue close 4',
      'git log && gh issue close 4',
      'git log || gh issue close 4',
      'git log | gh issue close 4',
      'git log & gh issue close 4',
      'git log\ngh issue close 4',
      'echo $(gh issue close 4)',
      'echo `gh issue close 4`',
      'echo "$(gh issue close 4)"',
      'echo "`id`"',
      'gh pr view $PR',
      'git log > out.txt',
      'cat < /etc/passwd',
      '(gh issue close 4)',
      '{ gh issue close 4; }',
      "echo 'unclosed",
      '',
    ]) denied(command)
  })

  it('denies commands off the list and disguised names', () => {
    for (const command of ['curl -X POST https://x', 'bash -c "gh issue close 4"', 'sh x.sh', 'node -e 1', 'npm test', 'xargs gh issue close', 'env gh issue close 4', 'GH_HOST=x gh pr view 1', '"gh" issue close 4', 'g\\h issue close 4', 'sed -i s/a/b/ f', 'awk "{system(1)}"', 'tee f', 'rm -rf .', 'git push', 'git commit -m x', 'git checkout main', 'git tag v1', 'git config core.pager x']) denied(command)
  })

  it('denies read commands given options that run programs or write files', () => {
    for (const command of [
      'git -c core.pager=x log',
      'git log --output=x',
      'git diff --output x',
      'git grep -O foo',
      'git grep -nO foo',
      'git grep --open-files-in-pager=vim foo',
      'git diff --ext-diff',
      'find . -exec rm {} +',
      'find . -name x -delete',
      'find . -fprint out',
      'rg --pre ./x foo',
      'sort -o out in',
      'sort -ro out in',
      'sort --compress-program=x in',
      'uniq in out',
    ]) denied(command)
  })

  it('denies abbreviated long options that write files or run programs', () => {
    for (const command of [
      'sort --out=x in',
      'sort --outp x in',
      'sort --compress-prog=sh in',
      'sort --comp=sh in',
      'git log --out=x',
      'git diff --ext',
      'git grep --open-files=vim foo',
      'rg --pr ./x foo',
    ]) denied(command)
  })

  it('still allows distinct long options that share a prefix', () => {
    allowed('rg --pre-glob "*.gz" foo')
    allowed('git log --oneline -5')
  })

  it('keeps single-quoted operators literal', () => {
    allowed("grep -n 'a; gh issue close 4 > x $(y)' src/a.js")
  })
})

describe('verifier guard wiring', () => {
  it('runs as a hook on stdin and denies a write', () => {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'verifier-guard.js')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh issue close 4' }, agent_type: AGENT }),
      encoding: 'utf8',
    })
    assert.equal(result.status, 0)
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny')
  })

  it('is registered for Bash, file writes and every MCP tool', () => {
    const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse
    const entry = hooks.find(h => h.hooks.some(x => x.command.includes('verifier-guard.js')))
    const matcher = new RegExp('^(?:' + entry.matcher + ')$')
    for (const tool of ['Bash', 'Write', 'Edit', 'NotebookEdit', 'mcp__github__add_issue_comment', 'mcp__atlassian__transitionJiraIssue']) assert.ok(matcher.test(tool), tool)
  })

  it('the verify-resolved-issues workflow spawns the read-only verifier agent', () => {
    const script = fs.readFileSync(path.join(ROOT, 'skills', 'verify-resolved-issues', 'verify-resolved-issues.workflow.js'), 'utf8')
    assert.match(script, /const VERIFIER_AGENT = 'co-dev:resolved-issue-verifier'/)
    assert.match(script, /agentType: VERIFIER_AGENT/)
    assert.doesNotMatch(script, /general-purpose/)
    assert.doesNotMatch(script, /run the narrow suite|run it against the affected paths/)
  })

  it('the verifier agent grants no write tool', () => {
    const text = fs.readFileSync(path.join(ROOT, 'agents', 'resolved-issue-verifier.md'), 'utf8')
    assert.match(text, /^name: resolved-issue-verifier$/m)
    const tools = /^tools: (.*)$/m.exec(text)[1].split(',').map(t => t.trim())
    for (const tool of tools) {
      const op = tool.split('__').pop()
      assert.ok(['Read', 'Grep', 'Glob', 'Bash'].includes(tool) || call(tool) === null, tool)
      assert.doesNotMatch(op, /write|add|create|update|transition|edit|delete|merge/i, tool)
    }
  })
})
