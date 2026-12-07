import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { sessionFiles, stateDir, statusText } from './budget.mjs'
import { githubRepo, jiraBase, linkify, prUrls, refUrl } from './links.mjs'
import { findReport, headline } from './report.mjs'
import { addAgent, agentName, agentSummary, attachPr, finishAgent, hasAgent, isWatched, noteCall, runsText, startRun, tally, visible, workflowName } from './runs.mjs'
import type { Run } from './state'

const PANE = 'co-dev-runs'
const CARD_MIN_COLUMNS = 60
const TICK_MS = 10 * 1000
const MARK = { running: '…', done: '✓', failed: '✗', stopped: '■' } as const

const runs = atom({ plugin: 'co-dev', key: 'runs' } as const, [] as Run[], { shape: 'runs-2' })

type LinkContext = { repo: string | null; jira: string | null }

let context: Promise<LinkContext> | null = null
let isTicking = false
let shownStatus: string | undefined

async function quietly(work: () => Promise<unknown>) {
  try {
    await work()
  } catch {
    return undefined
  }
}

function linkContext($: EngineInterface): Promise<LinkContext> {
  context ??= Promise.all([$.session.repo().catch(() => null), $.env.get('JIRA_URL').catch(() => undefined)])
    .then(([repo, jira]) => ({ repo: githubRepo(repo?.remote), jira: jiraBase(jira) }))

  return context
}

async function refreshStatus($: EngineInterface) {
  const dir = stateDir({ XDG_CACHE_HOME: await $.env.get('XDG_CACHE_HOME'), HOME: await $.env.get('HOME') })
  let text: string | undefined

  if (dir !== null) {
    const names = await $.fs.list(dir).then(entries => entries.map(entry => entry.name), () => [] as string[])
    const files = sessionFiles(await $.session.id(), names)

    if (files.main !== null) {
      const raw = await Promise.all([files.main, ...files.agents].map((name: string) => $.fs.read(dir + '/' + name).then(body => body, () => null)))
      const [main, ...agents] = raw.map(body => {
        try {
          return body === null ? null : JSON.parse(body) as unknown
        } catch {
          return null
        }
      })
      text = statusText(main, agents, await $.clock.now())
    }
  }

  if (text !== shownStatus) {
    shownStatus = text
    $.ui.status(text)
  }
}

function startClock($: EngineInterface) {
  if (isTicking) return

  isTicking = true
  $.clock.every(TICK_MS, () => void quietly(() => refreshStatus($)))
  void quietly(() => refreshStatus($))
}

async function openPane($: EngineInterface) {
  try {
    return (await $.ui.open({ id: PANE, title: 'Parallel runs' })).isPlaced
  } catch {
    return false
  }
}

async function noteStep($: EngineInterface, agentId: string, tool: string, input: Record<string, unknown>) {
  if (hasAgent(await read($, runs), agentId)) await update($, runs, list => noteCall(list, agentId, { tool, input }))
}

async function noteResult($: EngineInterface, name: string | null, agentId: string | undefined, haystack: string, result: unknown, text: string | undefined) {
  const runId = (result as { runId?: unknown } | undefined)?.runId

  if (name !== null && typeof runId === 'string') {
    const at = await $.clock.now()
    await update($, runs, list => startRun(list, { runId, name, at }))
    if (isWatched(name)) void openPane($)
  }

  for (const url of prUrls(text)) {
    await update($, runs, list => attachPr(list, { agentId, haystack, url }))
  }
}

async function noteAgent($: EngineInterface, runId: string, agentId: string, label: string) {
  const at = await $.clock.now()
  await update($, runs, list => addAgent(list, { runId, agentId, label, at }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'co-dev-runs', description: 'Show the agents of the parallel work-issue, sprint-quick-wins and code-review-deep runs' })
    startClock($)

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    startClock($)

    return next(e)
  })

  on('command.run', { command: 'co-dev-runs' }, async $ => {
    const isPlaced = await openPane($)
    const text = runsText(await read($, runs), await $.clock.now())

    return { text: isPlaced ? 'Parallel runs pane opened.\n\n' + text : text }
  })

  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    const name = e.tool === 'Workflow' ? workflowName(e) : null

    if (agentId !== undefined) await quietly(() => noteStep($, agentId, e.tool, e as unknown as Record<string, unknown>))

    const ran = await next(e)

    await quietly(() => noteResult($, name, agentId, JSON.stringify(e), ran.result, ran.text))

    return ran
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const runId = e.workflow?.runId
    const agentId = spawned.agentId

    if (runId && agentId !== undefined) await quietly(() => noteAgent($, runId, agentId, e.description))

    return spawned
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    await quietly(async () => {
      const at = await $.clock.now()
      await update($, runs, list => finishAgent(list, e.agentId, e.status, { at, text: e.text }))
    })

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const text = linkify(e.props.text, await linkContext($))
    const counts = findReport(text)
    const isNarrow = (e.viewport?.columns ?? Infinity) < CARD_MIN_COLUMNS

    if (counts === null || isNarrow) {
      return text === e.props.text ? next(e) : next({ ...e, props: { ...e.props, text } })
    }

    const { Box, Markdown, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" borderStyle="round" paddingX={1}>
        <Text bold>Report · {headline(counts)}</Text>
        <Markdown text={text} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Link, Text } = $.ui.resolve(e)
    const shown: Run[] = visible(await read($, runs))
    const ctx = await linkContext($)
    const width = Math.max(20, e.props.bodyColumns)
    const now = await $.clock.now()

    if (shown.length === 0) return <Text dimColor>No parallel run yet. It fills in when work-issue, sprint-quick-wins or code-review-deep starts its agents.</Text>

    return (
      <Box flexDirection="column">
        {shown.map(run => (
          <Box key={run.runId} flexDirection="column" marginBottom={1}>
            <Text bold>{run.name} · {tally(run)}</Text>
            {run.agents.map(agent => {
              const issue = agent.ref === null ? null : refUrl(agent.ref, ctx)
              const name = agentName(agent)
              const summary = agentSummary(agent, now)
              const detail = agent.status === 'running' ? (agent.step === agent.phase ? null : agent.step) : agent.outcome ?? null
              const prs = agent.prs ?? (agent.pr === null ? [] : [agent.pr])

              return (
                <Box key={agent.id} flexDirection="column">
                  <Box>
                    <Text color={agent.status === 'failed' ? 'error' : agent.status === 'done' ? 'success' : undefined}>{MARK[agent.status]} </Text>
                    {issue === null ? <Text bold>{name}</Text> : <Link href={issue} label={name} />}
                    {summary !== '' && <Text dimColor>{' · ' + summary}</Text>}
                  </Box>
                  {detail !== null && <Text dimColor wrap="truncate-end">{'  ' + detail.slice(0, width - 2)}</Text>}
                  {prs.map(pr => <Link key={pr} href={pr} label={'  PR ' + pr.replace(/^https:\/\/github\.com\//, '')} />)}
                </Box>
              )
            })}
          </Box>
        ))}
      </Box>
    )
  })
}
