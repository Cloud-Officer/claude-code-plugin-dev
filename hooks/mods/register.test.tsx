import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PLUGIN = 'co-dev'
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const MIN = 60 * 1000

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
  mock.clock(on, { now: 1000 })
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
  expect((await ui.find({ type: 'Text', text: /testing/ }))?.text).toBe(' · 0 min · testing (1 test run)')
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

test('the runs command answers in text when no pane can be placed', async ($, on) => {
  repo(on, null)
  mock.env(on, {})
  mock.clock(on, { now: 0 })
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'narrow' } }))

  const answer = await $.command.run({ command: 'co-dev-runs', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  expect(answer.text).toBe('No parallel work-issue, sprint-quick-wins or code-review-deep run in this session yet.')
})

function budgetFiles(on: On, files: Record<string, unknown>) {
  on('session.id', () => ({ value: 's1' }))
  on('fs.list', () => ({ value: Object.keys(files).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }))
  on('fs.read', (_, e) => {
    const name = String((e as { path?: unknown }).path).split('/').pop() ?? ''

    return { value: JSON.stringify(files[name]) }
  })
  on('command.register', () => ({ value: { command: 'co-dev-runs' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('the status line shows the work-issue clock against its budget', async ($, on) => {
  mock.env(on, { HOME: '/home/me' })
  const clock = mock.clock(on, { now: 30 * MIN })
  const lines: (string | undefined)[] = []
  on('ui.status', (_, e) => {
    lines.push((e as { text?: string }).text)

    return { value: undefined }
  })
  const files: Record<string, unknown> = { 's1.json': { started: 0, waited: 5 * MIN, idleSince: null, edits: 3, touched: 30 * MIN } }
  budgetFiles(on, files)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(lines.at(-1)).toBe('work-issue: 25 / 40 min (small change, 3 edits) · past the 20 min warning')

  files['s1.json'] = { batch: true, touched: 31 * MIN }
  files['s1.agent-a.json'] = { started: 30 * MIN, waited: 0, edits: 30, touched: 31 * MIN }
  await clock.advance(10 * 1000)
  expect(lines.at(-1)).toBe('work-issue batch: 1 running, slowest 0 / 60 min (large change, 30 edits)')

  delete files['s1.json']
  delete files['s1.agent-a.json']
  await clock.advance(10 * 1000)
  expect(lines.at(-1)).toBeUndefined()
})
