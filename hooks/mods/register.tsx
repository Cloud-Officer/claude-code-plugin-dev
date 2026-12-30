import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { applyUpdates, boardLines, boardText, DESCRIPTION, INPUT_SCHEMA, isBoardActive, parseInput, statusColor, TOOL, TOOL_ID } from './board.mjs'
import { githubRepo, jiraBase, linkify, prUrls, refUrl } from './links.mjs'
import { activeRun, applyFinal, boardBand, counts, finalResults, fit, GATES, gatesOf, isIssueRun, isTodoActive, MARKS, noProgress, noteProof, reviewFor, runBand, runRefs, statusText, todoBand, todoGates } from './progress.mjs'
import type { GateKey, GateState } from './progress.mjs'
import { cardTitle } from './report.mjs'
import { dropAbandoned, isReviewShown, moveCard, noteReader, noteReviewAnswer, noteReviewCall, noteReviewOutput, pauseReviews, reviewBand, reviewState, reviewText } from './reviews.mjs'
import { addAgent, agentName, agentSummary, attachPr, finishAgent, hasAgent, isWatched, noteCall, outcomeOf, runsText, startRun, tally, visible, workflowName } from './runs.mjs'
import type { Board, Review, Run, Todo } from './state'

const PANE = 'co-dev-runs'
const CARD_MIN_COLUMNS = 60
const MARK = { running: '…', done: '✓', failed: '✗', stopped: '■' } as const

const runs = atom({ plugin: 'co-dev', key: 'runs' } as const, [] as Run[], { shape: 'runs-3' })
const board = atom({ plugin: 'co-dev', key: 'board' } as const, null as Board | null, { shape: 'board-1' })
const todos = atom({ plugin: 'co-dev', key: 'todos' } as const, [] as Todo[], { shape: 'todos-1' })
const prs = atom({ plugin: 'co-dev', key: 'prs' } as const, [] as string[], { shape: 'prs-1' })
const reviews = atom({ plugin: 'co-dev', key: 'reviews' } as const, [] as Review[], { shape: 'reviews-1' })
const card = atom({ plugin: 'co-dev', key: 'card' } as const, null as string | null, { shape: 'card-1' })

type LinkContext = { repo: string | null; jira: string | null }

let context: Promise<LinkContext> | null = null
let shownStatus: string | undefined

function toast($: EngineInterface, key: string, text: string) {
  $.ui.toast('co-dev: ' + text.replace(/\s+/g, ' ').slice(0, 160), { place: 'bar', key })
}

async function refreshStatus($: EngineInterface) {
  const text = statusText(counts(await read($, runs), await read($, board), await read($, prs)))

  if (text !== shownStatus) {
    shownStatus = text
    $.ui.status(text)
  }
}

function gateLine(ref: string, gates: Record<GateKey, GateState>, level: string | null) {
  return ref + '  ' + GATES.map(([key, label]) => MARKS[gates[key]] + ' ' + label + (key === 'review' && level ? ' (' + level + ')' : '')).join('  ')
}

async function noteTodos($: EngineInterface, list: Todo[], id: string) {
  const review = todoGates(list)?.review

  await update($, todos, () => list)
  const from = await read($, card)
  await update($, card, () => id)
  if (review === 'pending') await update($, reviews, dropAbandoned)
  if (review === 'running' || review === 'done') await update($, reviews, all => moveCard(all, from, id))
}

function isReviewScript(command: unknown) {
  const text = String(command ?? '')

  return /review-state\.js["']?\s+(?:history|outcome)\b/.test(text) && !/\bgh\s+pr\s+create\b/.test(text)
}

async function noteReview($: EngineInterface, command: unknown, result: unknown) {
  const stdout = (result as { stdout?: unknown } | undefined)?.stdout

  if (typeof stdout !== 'string' || !/review-(?:state|level)\.js/.test(String(command))) return

  const before = await read($, reviews)
  const id = await read($, card)
  const isListDone = todoGates(await read($, todos))?.review === 'done'
  await update($, reviews, list => noteReviewOutput(list, command, stdout, id, isListDone))

  for (const one of await read($, reviews)) {
    if (one.level !== null && one.reason !== null && !before.some(old => old.pr === one.pr && old.level === one.level && old.reason === one.reason)) toast($, 'review', 'PR #' + one.pr + ' review level ' + one.level + ': ' + one.reason)
  }
}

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

async function noteResult($: EngineInterface, name: string | null, agentId: string | undefined, haystack: string, result: unknown, text: string | undefined, toolUseId: string) {
  const launched = result as { runId?: unknown; workflowName?: unknown } | undefined
  const runId = launched?.runId
  const runName = name ?? (typeof launched?.workflowName === 'string' && launched.workflowName ? launched.workflowName : null)

  if (runName !== null && typeof runId === 'string') {
    await update($, runs, list => startRun(list, { runId, name: runName, toolUseId }))
    await update($, reviews, pauseReviews)
    if (isWatched(runName)) void openPane($)
  }

  for (const url of prUrls(text)) {
    await update($, runs, list => attachPr(list, { agentId, haystack, url }))

    if (!(await read($, prs)).includes(url)) {
      await update($, prs, list => [...list, url])
      toast($, 'pr', 'PR opened ' + url)
    }
  }
}

async function noteAgent($: EngineInterface, runId: string, agentId: string, label: string) {
  await update($, runs, list => addAgent(list, { runId, agentId, label }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'co-dev-runs', description: 'Show the parallel runs and the progress board of the long co-dev skills' })
    await $.tool.register({ name: TOOL, description: DESCRIPTION, inputSchema: INPUT_SCHEMA })
    await quietly(() => refreshStatus($))

    return next(e)
  })

  on('command.run', { command: 'co-dev-runs' }, async $ => {
    const isPlaced = await openPane($)
    const current = await read($, board)
    const reviewed = await read($, reviews)
    const text = runsText(await read($, runs)) + (reviewed.length ? '\n\n' + ['reviews', ...reviewed.map(one => '  ' + reviewText(one) + (one.reason ? ' · ' + one.reason : ''))].join('\n') : '') + (current ? '\n\n' + boardText(current) : '')

    return { text: isPlaced ? 'Parallel runs pane opened.\n\n' + text : text }
  })

  on('tool.call', { tool: TOOL_ID }, async ($, e) => {
    const input = parseInput(e as unknown as Record<string, unknown>)

    if (typeof input === 'string') return { deny: 'progress_board: ' + input }

    if (input.action === 'set') {
      await update($, board, () => ({ title: input.title, groups: input.groups }))
      await update($, reviews, pauseReviews)
    } else {
      const current = await read($, board)

      if (!current) return { deny: 'progress_board: no board yet; call set first' }

      const changed = applyUpdates(current, input.updates)

      if (typeof changed === 'string') return { deny: 'progress_board: ' + changed }

      await update($, board, () => changed)

      for (const item of input.updates) {
        if (item.status === 'blocked' || item.status.startsWith('failed')) toast($, 'blocked', item.name + ' ' + item.status)
        if (item.status === 'question') toast($, 'question', item.name + ' waits for your answer')
      }
    }

    await quietly(() => refreshStatus($))

    return { result: 'Board updated. It shows above the prompt and in /co-dev-runs.' }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'progress_board failed; print the board as text instead.' }))

  on('tool.call', async ($, e, next) => {
    const agentId = e.agentId
    const name = e.tool === 'Workflow' ? workflowName(e) : null
    const input = e as unknown as Record<string, unknown>

    if (agentId !== undefined) await quietly(() => noteStep($, agentId, e.tool, input))
    if (agentId === undefined && e.tool === 'TodoWrite' && Array.isArray(input.todos)) await quietly(() => noteTodos($, input.todos as Todo[], e.tool_use_id))
    if (e.tool === 'Bash') await quietly(() => update($, runs, list => noteProof(list, input.command)))

    if (agentId === undefined && ['AskUserQuestion', 'Skill', 'Agent'].includes(e.tool)) await quietly(() => update($, reviews, list => noteReviewCall(list, e.tool, input)))

    const ran = await next(e).finally(() => (agentId === undefined && e.tool === 'AskUserQuestion' ? quietly(() => update($, reviews, noteReviewAnswer)) : undefined))

    if (agentId === undefined && e.tool === 'Bash') await quietly(() => noteReview($, input.command, ran.result))
    await quietly(() => noteResult($, name, agentId, JSON.stringify(e), ran.result, isReviewScript(input.command) ? undefined : ran.text, e.tool_use_id))
    await quietly(() => refreshStatus($))

    return ran
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const runId = e.workflow?.runId
    const agentId = spawned.agentId

    if (runId && agentId !== undefined) await quietly(() => noteAgent($, runId, agentId, e.description))
    if (!runId && agentId !== undefined) await quietly(() => update($, reviews, list => noteReader(list, agentId, false)))

    return spawned
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    await quietly(() => update($, reviews, list => noteReader(list, e.agentId, true)))
    await quietly(async () => {
      const known = hasAgent(await read($, runs), e.agentId)

      await update($, runs, list => finishAgent(list, e.agentId, e.status, { text: e.text }))

      if (!known) return

      const agent = (await read($, runs)).flatMap(run => run.agents).find(one => one.id === e.agentId)
      const outcome = outcomeOf(e.text)
      const who = agent ? agentName(agent) : 'an agent'

      if (outcome?.question) toast($, 'question', who + ' waits for your answer')
      else if (outcome && !outcome.ok) toast($, 'blocked', who + ' ' + outcome.text)
      else if (e.status === 'failed') toast($, 'blocked', who + ' failed')
    })
    await quietly(() => refreshStatus($))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.append', async ($, e, next) => {
    const stored = await next(e)

    if (e.agentId === undefined && (e.door === 'prompt' || e.door === 'command')) await quietly(() => update($, reviews, pauseReviews))

    if (e.agentId === undefined && e.door !== 'response' && e.door !== 'prompt') {
      await quietly(async () => {
        const text = e.message.content.map(block => (block.type === 'text' ? block.text : block.type === 'tool_result' && typeof block.content === 'string' ? block.content : '')).join('\n')

        if (e.door === 'hook-context') for (const line of noProgress(text)) toast($, 'progress', line)

        const results = text.includes('"needs_input"') || text.includes('"success"') ? finalResults(text) : null

        if (results !== null) {
          await update($, runs, list => applyFinal(list, results))

          const waiting = results.filter(one => Array.isArray(one.needs_input) && one.needs_input.length > 0).length

          if (waiting > 0) toast($, 'question', waiting + (waiting === 1 ? ' issue waits' : ' issues wait') + ' for your design answers')
          await refreshStatus($)
        }
      })
    }

    return stored
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const run = activeRun(await read($, runs))
    const current = await read($, board)
    const list = await read($, todos)
    const reviewing = await read($, reviews)
    const parts = run ? runBand(run) : reviewing.some(isReviewShown) ? reviewBand(reviewing) : isBoardActive(current) && current ? boardBand(current) : isTodoActive(list) ? todoBand(list) : null

    if (parts === null) return next(e)

    const { Text } = $.ui.resolve(e)

    return <Text dimColor wrap="truncate-end">{fit(parts, Math.max(20, e.props.bodyColumns))}</Text>
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const gates: [string, Record<GateKey, GateState>, string | null][] = []
    const all = await read($, reviews)

    if (e.props.tool === 'Workflow') {
      const run = (await read($, runs)).find(one => one.toolUseId === e.props.tool_use_id)

      if (run && isIssueRun(run)) for (const ref of runRefs(run)) gates.push([ref, gatesOf(run, ref, all), reviewFor(run, ref, all)?.level ?? null])
    } else if (e.props.tool === 'TodoWrite') {
      const found = todoGates(((e.props.input as { todos?: Todo[] } | undefined)?.todos) ?? [])

      const mine = all.findLast(one => one.card !== null && one.card === e.props.tool_use_id)

      if (found) gates.push(['work-issue', mine ? { ...found, review: reviewState(mine) } : found, mine?.level ?? null])
    }

    if (gates.length === 0) return next(e)

    const row = await next(e)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" borderStyle="round" paddingX={1}>
        {row}
        {gates.map(([ref, one, level]) => <Text key={ref} wrap="truncate-end">{gateLine(ref, one, level)}</Text>)}
      </Box>
    )
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const text = linkify(e.props.text, await linkContext($))
    const title = cardTitle(text)
    const isNarrow = (e.viewport?.columns ?? Infinity) < CARD_MIN_COLUMNS

    if (title === null || isNarrow) {
      return text === e.props.text ? next(e) : next({ ...e, props: { ...e.props, text } })
    }

    const { Box, Markdown, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" borderStyle="round" paddingX={1}>
        <Text bold>{title}</Text>
        <Markdown text={text} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Link, Text } = $.ui.resolve(e)
    const shown: Run[] = visible(await read($, runs))
    const ctx = await linkContext($)
    const width = Math.max(20, e.props.bodyColumns)

    const current = await read($, board)

    const reviewed = await read($, reviews)

    if (shown.length === 0 && current === null && reviewed.length === 0) return <Text dimColor>No parallel run, review or progress board yet. It fills in when work-issue, sprint-quick-wins or code-review-deep starts its agents, /review-pr reviews a PR, or a long skill sets its board.</Text>

    return (
      <Box flexDirection="column">
        {current !== null && (
          <Box flexDirection="column" marginBottom={1}>
            {boardLines(current).map((line, index) => (line.kind === 'item'
              ? <Text key={String(index)} color={statusColor(line.status)} wrap="truncate-end">{line.text}</Text>
              : <Text key={String(index)} bold={line.kind !== 'blank'} dimColor={line.kind === 'rule'}>{line.text || ' '}</Text>))}
          </Box>
        )}
        {reviewed.length > 0 && (
          <Box flexDirection="column" marginBottom={1}>
            <Text bold>Reviews</Text>
            {reviewed.map(one => <Text key={one.url ?? String(one.pr)} wrap="truncate-end">{'  ' + MARKS[reviewState(one)] + ' ' + reviewText(one) + (one.reason ? ' · ' + one.reason : '')}</Text>)}
          </Box>
        )}
        {shown.map(run => (
          <Box key={run.runId} flexDirection="column" marginBottom={1}>
            <Text bold>{run.name} · {tally(run)}</Text>
            {run.agents.map(agent => {
              const issue = agent.ref === null ? null : refUrl(agent.ref, ctx)
              const name = agentName(agent)
              const summary = agentSummary(agent)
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
