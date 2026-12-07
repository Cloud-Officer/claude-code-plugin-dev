export type Budget = { name: string; warn: number; stop: number }
export type BudgetState = {
  started?: number
  waited?: number
  idleSince?: number | null
  edits?: number
  changed?: number
  mobile?: boolean
  batch?: boolean
  touched?: number
  ended?: number
}

export const BUDGETS: readonly { name: string; maxEdits: number; warn: number; stop: number }[]
export function budgetFor(state: BudgetState): Budget
export function stateDir(env: { XDG_CACHE_HOME?: string; HOME?: string }): string | null
export function isLive(state: unknown, now: number): state is BudgetState & { touched: number }
export function endOf(state: BudgetState, now: number): number | null
export function elapsed(state: BudgetState & { started: number }, now: number): number
export function sessionFiles(session: string, names: readonly string[]): { main: string | null; agents: string[] }
export function statusText(main: unknown, agents: readonly unknown[], now: number): string | undefined
