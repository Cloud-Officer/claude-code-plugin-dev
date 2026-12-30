export type IssueResult = {
  ok: boolean
  question: boolean
  tests: boolean
  docs: boolean
  proof: 'none' | 'checked' | 'due'
  reason: string | null
}

export type RunAgent = {
  id: string
  label: string
  ref: string | null
  step: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  pr: string | null
  refs?: string[]
  phase?: string
  edits?: number
  tests?: number
  outcome?: string | null
  prs?: string[]
  results?: Record<string, IssueResult>
}

export type Run = {
  runId: string
  name: string | null
  agents: RunAgent[]
  toolUseId?: string
  proofs?: string[]
  results?: Record<string, IssueResult>
  prsByRef?: Record<string, string>
}

export type Review = {
  pr: number
  url: string | null
  head: string | null
  level: string | null
  reason: string | null
  stage: string
  verdict: string | null
  outcome: 'accepted' | 'fixed' | 'left' | 'skipped' | null
  isAsking: boolean
  isPaused: boolean
  readers: Record<string, boolean>
  card: string | null
}

export type BoardStatus =
  | 'pending'
  | 'running'
  | 'linter-retry'
  | 'pr-open'
  | 'ci-retry-rerun'
  | 'ci-retry-lintfix'
  | 'done'
  | 'blocked'
  | 'question'
  | 'failed'
  | 'failed: linter'
  | 'failed: dependency-update'
  | 'failed: pr-ci'
  | 'failed: repo-state'
  | 'timed-out'

export type BoardItem = { name: string; status: BoardStatus }

export type BoardGroup = { title?: string; deps?: string[]; items: BoardItem[] }

export type Board = { title: string; groups: BoardGroup[] }

export type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm?: string }

declare module 'claude-code' {
  interface McpToolInputs {
    'mcp__co-dev__progress_board': {
      action: 'set' | 'update'
      title?: string
      items?: { name: string; status?: BoardStatus }[]
      groups?: { title?: string; deps?: string[]; items: { name: string; status?: BoardStatus }[] }[]
      updates?: { name: string; status: BoardStatus }[]
    }
  }

  interface PluginState {
    'co-dev': {
      runs: Shaped<Run[]>
      board: Shaped<Board | null>
      todos: Shaped<Todo[]>
      prs: Shaped<string[]>
      reviews: Shaped<Review[]>
      card: Shaped<string | null>
    }
  }
}
