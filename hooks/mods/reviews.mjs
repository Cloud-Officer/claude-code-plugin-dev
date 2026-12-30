const MAX_REVIEWS = 20
const STATE_CALL = /review-state\.js["']?\s+(history|record|report|decisions|outcome)\b([^;&|<\n]*)/g
const HISTORY = /"pr":\s*(\d+),\s*"url":\s*"([^"]+)",\s*"head":\s*"([0-9a-f]{40})",\s*"mode":\s*"(first|follow-up)"/g
const LEVEL = /"pr":\s*(\d+),\s*"level":\s*"(low|medium|high|xhigh)",\s*"reasons":\s*\[\s*("(?:[^"\\]|\\.)*")?/g
const VERDICT = /^\| (\d+) \| .* \| \*\*(Yes|No|Can't confirm)\*\* \|$/gm
const DECISION = /"pr":\s*(\d+),\s*"decision":\s*"(auto|ask|none)"/g
const OUTCOME = /"pr":\s*(\d+),\s*"url":\s*"([^"]+)",\s*"outcome":\s*"(accepted|fixed|left|skipped)"/g
const REVIEW_ARGS = /^\s*(low|medium|high|xhigh|max|ultra)\s+#?(\d+)\b/
const STAGES = {
  start: 'reading the ticket',
  earlier: 'checking earlier items',
  recheck: 'checking the fixes',
  code: 'code review',
  verify: 'checking findings',
  record: 'writing the report',
}

function prefer(list, pr, url) {
  return (url ? list.find(one => one.url === url) : undefined) ?? [...list].reverse().find(one => one.pr === pr && (!url || !one.url)) ?? null
}

function change(list, target, fields) {
  return target === null ? list : list.map(one => (one === target ? { ...one, isPaused: false, ...fields } : one))
}

function put(list, { pr, url = null }, fields) {
  const found = prefer(list, pr, url)

  if (found) return change(list, found, { ...fields, ...(url ? { url } : {}) })

  return [...list, { pr, url, head: null, level: null, reason: null, stage: STAGES.start, verdict: null, outcome: null, isAsking: false, isPaused: false, readers: {}, card: null, ...fields }].slice(-MAX_REVIEWS)
}

export function isReviewActive(review) {
  return review.outcome === null && review.verdict === null
}

export function isReviewShown(review) {
  return !review.isPaused && (isReviewActive(review) || review.isAsking)
}

export function pauseReviews(list) {
  return list.map(one => (one.isPaused ? one : { ...one, isPaused: true }))
}

export function noteReviewCall(list, tool, input) {
  if (tool === 'AskUserQuestion') return list.map(one => (!one.isPaused && one.outcome === null && one.verdict !== 'Yes' ? { ...one, isAsking: true } : one))

  if (tool === 'Skill' && /(?:^|:)code-review$/.test(String(input?.skill ?? ''))) {
    const match = REVIEW_ARGS.exec(String(input?.args ?? ''))

    const target = match ? list.findLast(one => one.pr === Number(match[2]) && isReviewActive(one)) ?? null : null

    return change(list, target, { level: match?.[1], stage: STAGES.code, readers: {} })
  }

  if (tool === 'Agent' && /review-finding-verifier$/.test(String(input?.subagent_type ?? ''))) {
    const prompt = String(input?.prompt ?? '')
    const active = list.filter(isReviewActive)
    const target = active.find(one => one.head !== null && prompt.includes(one.head)) ?? (active.length === 1 ? active[0] : null)

    return change(list, target, { stage: STAGES.verify, readers: {} })
  }

  return list
}

export function noteReviewAnswer(list) {
  return list.map(one => (one.isAsking ? { ...one, isAsking: false } : one))
}

export function noteReviewOutput(list, command, stdout, card = null, isListDone = false) {
  const text = String(command ?? '')
  const out = String(stdout ?? '')
  let next = list

  if (/review-level\.js/.test(text)) {
    for (const [, pr, level, reason] of out.matchAll(LEVEL)) next = change(next, prefer(next, Number(pr)), { level, reason: reason ? JSON.parse(reason) : null })
  }

  for (const call of text.matchAll(STATE_CALL)) next = noteStateCall(next, call, out, card, isListDone)

  return next
}

function noteStateCall(list, call, out, card, isListDone) {
  let next = list

  if (call[1] === 'history') {
    const isPushed = call[2].includes('--pushed')

    for (const [, pr, url, head, mode] of out.matchAll(HISTORY)) {
      const known = prefer(next, Number(pr), url)
      const isSameReview = isPushed || (mode === 'follow-up' && known?.head === head)

      next = put(next, { pr: Number(pr), url }, { head, stage: isPushed ? STAGES.recheck : mode === 'first' ? STAGES.start : STAGES.earlier, verdict: null, outcome: null, isAsking: false, readers: {}, ...(isSameReview ? {} : { level: null, reason: null }), ...(isPushed || isListDone ? {} : { card }) })
    }
  }

  if (call[1] === 'record') {
    const pr = /^\s*["']?(\d+)/.exec(call[2])

    if (pr && out.includes('recorded')) next = change(next, prefer(next, Number(pr[1])), { stage: STAGES.record })
  }

  if (call[1] === 'report') for (const [, pr, verdict] of out.matchAll(VERDICT)) next = change(next, prefer(next, Number(pr)), { verdict })

  if (call[1] === 'decisions') {
    const counts = new Map()

    for (const [, pr, decision] of out.matchAll(DECISION)) {
      const one = counts.get(pr) ?? { auto: 0, ask: 0, none: 0 }
      one[decision]++
      counts.set(pr, one)
    }

    for (const [pr, { auto, ask }] of counts) {
      const target = prefer(next, Number(pr))

      if (auto + ask > 0) next = change(next, target, { verdict: null, stage: [auto ? 'fixing ' + auto : '', ask ? 'asking ' + ask : ''].filter(Boolean).join(', ') })
    }
  }

  if (call[1] === 'outcome') for (const [, pr, url, outcome] of out.matchAll(OUTCOME)) next = put(next, { pr: Number(pr), url }, { outcome, isAsking: false, ...(outcome === 'skipped' ? { card } : {}) })

  return next
}

export function noteReader(list, agentId, isDone) {
  if (isDone) return list.map(one => (agentId in one.readers ? { ...one, readers: { ...one.readers, [agentId]: true } } : one))

  const reading = list.filter(one => isReviewActive(one) && one.stage === STAGES.code)

  return reading.length === 1 ? change(list, reading[0], { readers: { ...reading[0].readers, [agentId]: false } }) : list
}

export function dropAbandoned(list) {
  return list.filter(one => !isReviewActive(one))
}

export function moveCard(list, from, to) {
  return list.map(one => (one.card !== null && one.card === from ? { ...one, card: to } : one))
}

export function reviewState(review) {
  if (review === null) return 'pending'
  if (review.outcome === 'skipped') return 'skipped'
  if (review.outcome === 'fixed') return 'pending'
  if (review.outcome === 'accepted' || review.verdict === 'Yes') return 'done'
  if (review.outcome === 'left') return 'failed'
  if (review.isAsking) return 'question'

  return review.verdict === null ? 'running' : 'failed'
}

export function reviewText(review) {
  const readers = Object.values(review.readers)
  const count = review.stage === STAGES.code && readers.length > 0 ? ' (' + readers.filter(Boolean).length + '/' + readers.length + ' reviewers done)' : ''
  const now = review.outcome === 'left' ? 'left to you' : review.outcome === 'fixed' ? 'fixes pushed, not reviewed again' : review.outcome ?? (review.isAsking ? 'waiting for your answer' : review.verdict ?? review.stage + count)

  return 'PR #' + review.pr + (review.level ? ' [' + review.level + ']' : '') + ' ' + now
}

export function reviewBand(reviews) {
  return ['review', ...reviews.filter(isReviewShown).map(reviewText)]
}

export function reviewOf(list, url) {
  return list.find(one => one.url === url) ?? null
}
