import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

const PLUGIN = 'co-dev'
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

function repo(on: On, remote: string | null) {
  on('session.repo', () => ({ value: { root: '/work/app', remote, internal: false, name: null } }))
}

function engineDraws(on: On) {
  const drawn: string[] = []
  on('ui.render', { plugin: '*' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    const text = String((e.props as { text?: unknown }).text ?? '')
    drawn.push(text)

    return <Text>{text}</Text>
  })

  return drawn
}

function message(text: string, columns = 120) {
  return {
    plugin: PLUGIN,
    component: 'AssistantMessage',
    requestId: 'msg-' + text.length + '-' + columns,
    viewport: { columns, rows: 40 },
    props: { text, isFirstOfReply: true },
  } as const
}

test('ticket references in a reply become links to the repository and Jira', async ($, on) => {
  repo(on, 'git@github.com:acme/app.git')
  mock.env(on, { JIRA_URL: 'https://acme.atlassian.net/' })
  const drawn = engineDraws(on)

  const ui = await $.ui.mount({ ...message('Fixed #12 and DEV-7, see `#9` and acme/api#3, not ISO-27001.'), surface: 'terminal' })

  expect(drawn.at(-1)).toBe('Fixed [#12](https://github.com/acme/app/issues/12) and [DEV-7](https://acme.atlassian.net/browse/DEV-7), see `#9` and [acme/api#3](https://github.com/acme/api/issues/3), not ISO-27001.')
  await ui.unmount()
})

test('without a GitHub remote or JIRA_URL a reply is left as written', async ($, on) => {
  repo(on, 'https://gitlab.com/acme/app.git')
  mock.env(on, {})
  const drawn = engineDraws(on)

  const ui = await $.ui.mount({ ...message('Fixed #12 and DEV-7.'), surface: 'terminal' })

  expect(drawn.at(-1)).toBe('Fixed #12 and DEV-7.')
  await ui.unmount()
})

const REPORT = [
  'Triage done.',
  '',
  '| # | Sev | Finding |',
  '| --- | --- | --- |',
  '| 1 | Critical | Queue stopped |',
  '| 2 | High | Crash on launch |',
  '| 3 | High | Slow sign-in |',
].join('\n')

test('a severity table is drawn as a report card on every surface', async ($, on) => {
  repo(on, null)
  mock.env(on, {})

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...message(REPORT), surface })
    const title = await ui.find({ type: 'Text', text: /^Report/ })

    expect(title?.text).toBe('Report · 3 findings: 1 Critical · 2 High')
    expect(await ui.find({ type: 'Markdown' })).toBeDefined()
    await ui.unmount()
  }
})

test('a narrow terminal keeps the severity table as plain text', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const drawn = engineDraws(on)

  const ui = await $.ui.mount({ ...message(REPORT, 50), surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /^Report/ })).toBeUndefined()
  expect(drawn.at(-1)).toBe(REPORT)
  await ui.unmount()
})

const PANE = {
  plugin: PLUGIN,
  component: 'Pane',
  requestId: 'co-dev-runs',
  props: { title: 'Parallel runs', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const SCRIPT = "export const meta = { name: 'work-issue-parallel', description: 'x', phases: [] }\nphase('Implement')"

function spawnInput(agentIndex: number, description: string) {
  return {
    tool_use_id: 'toolu_wf',
    prompt: 'work',
    description,
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'opus',
    background: true,
    fork: false,
    workflow: { runId: 'wf_1', agentIndex },
  } as const
}

test('the pane follows each agent of a parallel run from start to PR', async ($, on) => {
  repo(on, 'git@github.com:acme/app.git')
  mock.env(on, {})
  const opened: string[] = []
  let spawned = 0
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('agent.spawn', () => ({ model: 'opus', agentId: 'agent-' + ++spawned }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Workflow') return { result: { status: 'async_launched', taskId: 't1', runId: 'wf_1', workflowName: 'work-issue-parallel' } }
    if (e.tool === 'Bash' && /gh pr create/.test(String((e as { command?: unknown }).command))) return { result: {}, text: 'https://github.com/acme/app/pull/40' }

    return { result: {} }
  })

  await $.tool.call({ tool: 'Workflow', script: SCRIPT })
  await $.agent.spawn(spawnInput(1, 'impl:12'))
  await $.agent.spawn(spawnInput(2, 'impl:DEV-7'))
  await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'agent-1' })

  expect(opened).toEqual(['co-dev-runs'])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /work-issue-parallel/ }))?.text).toBe('work-issue-parallel · 0/2 done')
  expect((await ui.find({ type: 'Text', text: /Bash/ }))?.text).toBe('  Bash: npm test')
  expect((await ui.find({ type: 'Text', text: /testing/ }))?.text).toBe(' · testing (1 test run)')
  expect((await ui.find({ type: 'Link', key: undefined }))?.props).toMatchObject({ href: 'https://github.com/acme/app/issues/12', label: '12' })
  await ui.unmount()

  await $.agent.report({ agentId: 'agent-1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '{"success":true,"pr_title":"Feat #12: x"}' })
  await $.agent.report({ agentId: 'agent-2', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'failed', text: 'no' })
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --head issue-12 --title "Feat #12: x"' })

  for (const surface of SURFACES) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect((await pane.find({ type: 'Text', text: /work-issue-parallel/ }))?.text).toBe('work-issue-parallel · 2/2 done')
    expect((await pane.find({ type: 'Text', text: /^✗/ }))?.props).toMatchObject({ color: 'error' })
    expect((await pane.find({ type: 'Text', text: /Feat #12/ }))?.text).toBe('  Feat #12: x')
    expect((await pane.find({ type: 'Link', text: /PR/ }))?.props).toMatchObject({ href: 'https://github.com/acme/app/pull/40' })
    await pane.unmount()
  }
})

test('a run launched from a script file still fills the pane', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('agent.spawn', () => ({ model: 'opus', agentId: 'agent-1' }))
  on('tool.call', () => ({ result: { status: 'async_launched', taskId: 't1', runId: 'wf_1', workflowName: 'work-issue-parallel' } }))

  await $.tool.call({ tool: 'Workflow', scriptPath: '/tmp/work-issue.workflow.js' })
  await $.agent.spawn(spawnInput(1, 'impl:12'))

  expect(opened).toEqual(['co-dev-runs'])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /work-issue-parallel/ }))?.text).toBe('work-issue-parallel · 0/1 done')
  await ui.unmount()
})

test('the runs command answers in text when no pane can be placed', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'narrow' } }))

  const answer = await $.command.run({ command: 'co-dev-runs', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  expect(answer.text).toBe('No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.')
})

function band(bodyColumns: number) {
  return {
    plugin: PLUGIN,
    component: 'AbovePrompt',
    requestId: 'band-' + bodyColumns,
    props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns, scroll: { offset: 0, bodyRows: 10 }, view: {} },
  } as const
}

function toolRow(tool: string, tool_use_id: string, input: unknown = {}) {
  return {
    plugin: PLUGIN,
    component: 'ToolUse',
    requestId: tool_use_id,
    props: { tool_use_id, tool, input, isRunning: false, isErrored: false, isInterrupted: false },
  } as const
}

function watch(on: On) {
  const toasts: string[] = []
  const status: (string | undefined)[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.status', (_, e) => {
    status.push(e.text)

    return { value: undefined }
  })

  return { toasts, status }
}

const REPORTER = { subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' } } as const

async function issueRun($: Parameters<TestBody>[0], on: On) {
  let spawned = 0
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'narrow' } }))
  on('agent.spawn', () => ({ model: 'opus', agentId: 'agent-' + ++spawned }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Workflow') return { result: { status: 'async_launched', taskId: 't1', runId: 'wf_1', workflowName: 'work-issue-parallel' } }
    if (e.tool === 'Bash' && /gh pr create/.test(String((e as { command?: unknown }).command))) return { result: {}, text: 'https://github.com/acme/app/pull/88' }

    return { result: {} }
  })

  await $.tool.call({ tool: 'Workflow', script: SCRIPT, tool_use_id: 'wf-call' })
  await $.agent.spawn(spawnInput(1, 'design:12'))
  await $.agent.spawn(spawnInput(2, 'design:DEV-7'))
}

test('the band above the prompt follows a run at any width and on mobile', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  await issueRun($, on)
  await $.agent.report({ ...REPORTER, agentId: 'agent-1', status: 'completed', text: '{"approaches":[]}' })
  await $.agent.spawn(spawnInput(3, 'impl:12'))
  await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'agent-3' })

  const wide = await $.ui.mount({ ...band(120), surface: 'terminal' })
  expect((await wide.find({ type: 'Text' }))?.text).toBe('work-issue · 0/2 done · 12 testing · DEV-7 designing')
  await wide.unmount()

  const narrow = await $.ui.mount({ ...band(40), surface: 'mobile' })
  expect((await narrow.find({ type: 'Text' }))?.text).toBe('work-issue · 0/2 done · 12 testing · +1')
  await narrow.unmount()
})

test('toasts mark a PR, a blocked agent, a waiting question and a no-progress warning', async ($, on) => {
  repo(on, 'git@github.com:acme/app.git')
  mock.env(on, {})
  const { toasts, status } = watch(on)
  await issueRun($, on)
  await $.agent.report({ ...REPORTER, agentId: 'agent-2', status: 'completed', text: '{"success":false,"needs_input":["Which approach?"]}' })
  await $.agent.spawn(spawnInput(3, 'impl:12'))
  await $.agent.report({ ...REPORTER, agentId: 'agent-3', status: 'completed', text: '{"ref":"12","success":false,"block_reason":"tests fail on main"}' })
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --head issue-12 --title "#12: x"' })
  await $.session.append({ door: 'hook-context', origin: { kind: 'engine' }, uuid: 'u1', message: { type: 'attachment', content: [{ type: 'text', text: 'work-issue progress check (co-dev hook). No progress: `npm test` failed 3 times in a row. Stop this approach.' }] } } as never)

  expect(toasts).toEqual([
    'co-dev: DEV-7 waits for your answer',
    'co-dev: 12 blocked: tests fail on main',
    'co-dev: PR opened https://github.com/acme/app/pull/88',
    'co-dev: No progress: `npm test` failed 3 times in a row.',
  ])
  expect(status.at(-1)).toBe('co-dev: 1 PR opened · 0 blocked · 1 question waiting')
})

test('the Workflow row gets a gate card that ticks as each issue moves on', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  await issueRun($, on)
  await $.agent.report({ ...REPORTER, agentId: 'agent-1', status: 'completed', text: '{"approaches":[]}' })
  await $.agent.spawn(spawnInput(3, 'challenge:12'))
  await $.agent.report({ ...REPORTER, agentId: 'agent-3', status: 'completed', text: '{"open_points":[]}' })
  await $.agent.spawn(spawnInput(4, 'impl:12'))
  await $.agent.report({ ...REPORTER, agentId: 'agent-4', status: 'completed', text: '{"ref":"12","success":true,"test_status":"4 passed","docs_status":"README.md","proof_targets":["home"],"pr_title":"#12: x"}' })
  await $.tool.call({ tool: 'Bash', command: 'node skills/work-issue/scripts/proof.js publish-github --issue 12 --sha abc a.png' })
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --head issue-12 --title "#12: x"' })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...toolRow('Workflow', 'wf-call'), surface })
    expect((await ui.find({ type: 'Text', text: /^12 / }))?.text).toBe('12  ✓ Design  ✓ Challenge  ✓ Implement  ✓ Visual proof  ✓ Tests  ✓ Docs  ✓ PR  · Review')
    expect((await ui.find({ type: 'Text', text: /^DEV-7 / }))?.text).toBe('DEV-7  … Design  · Challenge  · Implement  · Visual proof  · Tests  · Docs  · PR  · Review')
    await ui.unmount()
  }
})

test('a single-issue todo list gets the same gate card', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const todos: { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm: string }[] = [
    { content: 'Get issue details', status: 'completed', activeForm: 'Getting' },
    { content: 'Design and challenge, change record', status: 'completed', activeForm: 'Designing' },
    { content: 'Implement the changes', status: 'in_progress', activeForm: 'Implementing the changes' },
    { content: 'Write and run tests', status: 'pending', activeForm: 'Testing' },
    { content: 'Update docs', status: 'pending', activeForm: 'Updating docs' },
    { content: 'Create PR', status: 'pending', activeForm: 'Opening the PR' },
  ]
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'TodoWrite', todos, tool_use_id: 'todo-1' })

  const card = await $.ui.mount({ ...toolRow('TodoWrite', 'todo-1', { todos }), surface: 'terminal' })
  expect((await card.find({ type: 'Text', text: /^work-issue/ }))?.text).toBe('work-issue  ✓ Design  ✓ Challenge  … Implement  – Visual proof  · Tests  · Docs  · PR  – Review')
  await card.unmount()

  const line = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect((await line.find({ type: 'Text' }))?.text).toBe('todo · 2/6 done · Implementing the changes')
  await line.unmount()
})

test('the progress board tool feeds the band and the status line', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const { toasts, status } = watch(on)

  const set = await $.tool.call({ tool: 'mcp__co-dev__progress_board', action: 'set', title: 'triage-monitoring', groups: [{ items: [{ name: 'web' }, { name: 'api' }, { name: 'ios' }] }] })
  expect(set.result).toBe('Board updated. It shows above the prompt and in /co-dev-runs.')

  await $.tool.call({ tool: 'mcp__co-dev__progress_board', action: 'update', updates: [{ name: 'web', status: 'done' }, { name: 'api', status: 'blocked' }, { name: 'ios', status: 'question' }] })

  const line = await $.ui.mount({ ...band(80), surface: 'terminal' })
  expect((await line.find({ type: 'Text' }))?.text).toBe('triage-monitoring · 1/3 done · api blocked · ios question')
  await line.unmount()

  expect(toasts).toEqual(['co-dev: api blocked', 'co-dev: ios waits for your answer'])
  expect(status.at(-1)).toBe('co-dev: 0 PRs opened · 1 blocked · 1 question waiting')

  const refused = await $.tool.call({ tool: 'mcp__co-dev__progress_board', action: 'update', updates: [{ name: 'android', status: 'done' }] })
  expect(JSON.stringify(refused)).toContain('not on the board: android')
})

test('the progress board accepts a flat list, also when it arrives as JSON text', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  watch(on)
  const board = '{ "tool": "mcp__co-dev__progress_board", "action": "set", "title": "review-pr" }'
  const lists: unknown[] = [[{ name: 'PR 1679' }], '["PR 1679"]', '[{"id":"1679","label":"PR 1679","status":"running"}]']

  for (const items of lists) {
    const set = await $.tool.call({ ...JSON.parse(board), items })
    expect(set.result).toBe('Board updated. It shows above the prompt and in /co-dev-runs.')

    const update = await $.tool.call({ tool: 'mcp__co-dev__progress_board', action: 'update', updates: [{ name: 'PR 1679', status: 'done' }] })
    expect(update.result).toBe('Board updated. It shows above the prompt and in /co-dev-runs.')
  }

  const refused = await $.tool.call({ ...JSON.parse(board), items: 'PR 1679' })
  expect(JSON.stringify(refused)).toContain('set needs at least one item, as items')
})

test('the batch result counts the issues waiting for design answers', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const { toasts, status } = watch(on)
  await issueRun($, on)
  const result = JSON.stringify({ defaultBranch: 'master', repoRoot: '/work/app', results: [{ ref: '12', success: false, needs_input: ['Which approach?'] }, { ref: 'DEV-7', success: false, held: true }] })

  await $.session.append({ door: 'delivery', origin: { kind: 'engine' }, uuid: 'u2', message: { type: 'user', content: [{ type: 'text', text: '<task-notification><result>' + result + '</result></task-notification>' }] } } as never)

  expect(toasts).toContain('co-dev: 1 issue waits for your design answers')
  expect(status.at(-1)).toBe('co-dev: 0 PRs opened · 0 blocked · 1 question waiting')
})

const VERDICT = ['| PR | Ticket | Does the job? | Free of blockers? | Merge? |', '| --- | --- | --- | --- | --- |', '| 5855 | DEV-5556 | No | No | **No** |', '| 5861 | DEV-5601 | Yes | Yes | **Yes** |', "| 5862 | DEV-5602 | Can't confirm | Yes | **Can't confirm** |"].join('\n')
const AUDIT = ['# Verify Resolved Issues — Dry Run', '', 'Candidates evaluated: 7', '  ✓ Verified (would close): 4', '  ✗ Not verified (would reopen + reassign): 2', '  — Skipped — needs manual tester: 1', '  — Skipped — insufficient signal: 0', '  ⚠ Errored — not audited: 0'].join('\n')
const COST = ['| Metric | Value |', '| --- | --- |', '| Verified recurring saving identified | $420/mo (~$5,040/yr) |', '', '| Severity | Count | Verified saving |', '| --- | --- | --- |', '| High | 2 | $400/mo |', '| Low | 1 | $20/mo |'].join('\n')

test('review verdicts, resolved-issue audits and cost savings get report cards', async ($, on) => {
  repo(on, null)
  mock.env(on, {})

  for (const [text, title] of [
    [VERDICT, "Review · 3 PRs: 1 Yes · 1 No · 1 Can't confirm"],
    [AUDIT, 'Resolved issues · 4 verified · 2 not verified · 1 skipped'],
    [COST, 'Report · 3 findings: 2 High · 1 Low · saving $420/mo (~$5,040/yr)'],
  ] as const) {
    const ui = await $.ui.mount({ ...message(text), surface: 'desktop' })
    expect((await ui.find({ type: 'Text', text: /·/ }))?.text).toBe(title)
    await ui.unmount()
  }
})

test('a review shows its level and stage above the prompt, in the pane and on the todo card', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const { toasts } = watch(on)
  const url = 'https://github.com/acme/app/pull/5'
  const seen: (string | undefined)[] = []
  const line = async () => {
    const ui = await $.ui.mount({ ...band(100), surface: 'terminal' })
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()

    return text
  }
  on('tool.call', async (_, e) => {
    const command = String((e as { command?: unknown }).command)
    if (e.tool === 'AskUserQuestion') seen.push(await line())
    if (/review-state\.js history/.test(command)) return { result: { stdout: JSON.stringify({ pr: 5, url, head: 'a'.repeat(40), mode: 'first' }, null, 2) } }
    if (/review-level\.js/.test(command)) return { result: { stdout: JSON.stringify({ pr: 5, level: 'high', reasons: ['new feature'] }, null, 2) } }

    return { result: {} }
  })
  const todos = [
    { content: 'Design and challenge', status: 'completed', activeForm: 'Designing' },
    { content: 'Implement the changes', status: 'completed', activeForm: 'Implementing' },
    { content: 'Create PR', status: 'completed', activeForm: 'Opening' },
    { content: 'Review the PR', status: 'in_progress', activeForm: 'Reviewing' },
  ]

  await $.tool.call({ tool: 'TodoWrite', todos, tool_use_id: 'todo-9' } as never)
  await $.tool.call({ tool: 'Bash', command: 'node review-state.js history 5' })
  await $.tool.call({ tool: 'Bash', command: 'node review-level.js 5' })
  await $.tool.call({ tool: 'Skill', skill: 'code-review', args: 'high 5 --include-nits' })

  expect(toasts).toEqual(['co-dev: PR #5 review level high: new feature'])
  expect(await line()).toBe('review · PR #5 [high] code review')

  await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)
  expect(seen).toEqual(['review · PR #5 [high] waiting for your answer'])
  expect(await line()).toBe('review · PR #5 [high] code review')

  const card = await $.ui.mount({ ...toolRow('TodoWrite', 'todo-9', { todos }), surface: 'terminal' })
  expect((await card.find({ type: 'Text', text: /^work-issue/ }))?.text).toContain('✓ PR  … Review (high)')
  await card.unmount()

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await pane.find({ type: 'Text', text: /PR #5/ }))?.text).toBe('  … PR #5 [high] code review · new feature')
  await pane.unmount()
})

test('a review of an existing PR is not a new PR, and it makes way for a board and a new prompt', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  const { toasts } = watch(on)
  const url = 'https://github.com/acme/app/pull/5'
  const stdout = JSON.stringify({ pr: 5, url, head: 'a'.repeat(40), mode: 'first' }, null, 2)
  on('tool.call', () => ({ result: { stdout }, text: stdout }))
  const line = async () => {
    const ui = await $.ui.mount({ ...band(100), surface: 'terminal' })
    const text = (await ui.find({ type: 'Text' }))?.text
    await ui.unmount()

    return text
  }

  await $.tool.call({ tool: 'Bash', command: 'node review-state.js history 5' })
  expect(toasts).toEqual([])
  expect(await line()).toBe('review · PR #5 reading the ticket')

  await $.session.append({ door: 'prompt', origin: { kind: 'user' }, uuid: 'u9', message: { type: 'user', content: [{ type: 'text', text: 'something else' }] } } as never)
  expect(await line()).toBe(undefined)

  await $.tool.call({ tool: 'Bash', command: 'gh pr create --body "runs review-state.js history 5"' })
  expect(toasts).toEqual(['co-dev: PR opened ' + url])
})
