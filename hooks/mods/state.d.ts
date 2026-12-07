export type RunAgent = {
  id: string
  label: string
  ref: string | null
  step: string
  status: 'running' | 'done' | 'failed' | 'stopped'
  pr: string | null
  refs?: string[]
  phase?: string
  startedAt?: number
  endedAt?: number | null
  edits?: number
  tests?: number
  outcome?: string | null
  prs?: string[]
}

export type Run = {
  runId: string
  name: string | null
  startedAt: number
  agents: RunAgent[]
}

declare module 'claude-code' {
  interface PluginState {
    'co-dev': { runs: Shaped<Run[]> }
  }
}
