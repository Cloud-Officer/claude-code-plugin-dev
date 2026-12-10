import type { IssueResult, Run, RunAgent } from './state'

export const WATCHED: readonly string[]
export function workflowName(input: { name?: unknown; script?: unknown }): string | null
export function isWatched(name: string | null): boolean
export function refOf(label: string): string | null
export function refsOf(label: string): string[]
export function phaseOf(tool: string, input: Record<string, unknown>): string | null
export function noteCall(runs: readonly Run[], agentId: string, call: { tool: string; input: Record<string, unknown> }): Run[]
export function outcomeOf(text: string | undefined): { ok: boolean; question?: boolean; text: string } | null
export function issueResult(one: unknown): IssueResult
export function reportResults(text: string | undefined): Record<string, IssueResult>
export function agentName(agent: RunAgent): string
export function agentSummary(agent: RunAgent): string
export function describeCall(tool: string, input: Record<string, unknown>): string
export function startRun(runs: readonly Run[], run: { runId: string; name: string | null; toolUseId?: string }): Run[]
export function addAgent(runs: readonly Run[], agent: { runId: string; agentId: string; label: string }): Run[]
export function hasAgent(runs: readonly Run[], agentId: string): boolean
export function setStep(runs: readonly Run[], agentId: string, step: string): Run[]
export function finishAgent(runs: readonly Run[], agentId: string, status: string, report?: { text?: string }): Run[]
export function attachPr(runs: readonly Run[], pr: { agentId?: string; haystack: string; url: string }): Run[]
export function visible(runs: readonly Run[]): Run[]
export function tally(run: Run): string
export function runsText(runs: readonly Run[]): string
export type { Run, RunAgent }
