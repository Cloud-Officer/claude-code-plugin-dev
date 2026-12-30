import type { Board, Review, Run, Todo } from './state'

export type GateKey = 'design' | 'challenge' | 'implement' | 'tests' | 'docs' | 'proof' | 'pr' | 'review'
export type GateState = 'done' | 'running' | 'failed' | 'question' | 'skipped' | 'pending'
export type Counts = { prs: number; blocked: number; questions: number }

export const GATES: readonly (readonly [GateKey, string])[]
export const MARKS: Record<GateState, string>
export const NO_PROGRESS: string
export function runRefs(run: Run): string[]
export function isIssueRun(run: Run): boolean
export function gatesOf(run: Run, ref: string, reviews?: readonly Review[]): Record<GateKey, GateState>
export function reviewFor(run: Run, ref: string, reviews: readonly Review[]): Review | null
export function refState(run: Run, ref: string): string
export function activeRun(runs: readonly Run[]): Run | null
export function runBand(run: Run): string[]
export function boardBand(board: Board): string[]
export function todoGates(todos: readonly Todo[]): Record<GateKey, GateState> | null
export function todoBand(todos: readonly Todo[]): string[]
export function isTodoActive(todos: readonly Todo[]): boolean
export function fit(parts: readonly string[], width: number): string
export function counts(runs: readonly Run[], board: Board | null, prs: readonly string[]): Counts
export function statusText(counts: Counts): string | undefined
export function noProgress(text: string | undefined): string[]
export function finalResults(text: string | undefined): Record<string, unknown>[] | null
export function applyFinal(runs: readonly Run[], results: readonly Record<string, unknown>[]): Run[]
export function noteProof(runs: readonly Run[], command: unknown): Run[]
