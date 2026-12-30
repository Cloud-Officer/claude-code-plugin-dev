import type { GateState } from './progress.mjs'
import type { Review } from './state'

export function isReviewActive(review: Review): boolean
export function isReviewShown(review: Review): boolean
export function pauseReviews(list: readonly Review[]): Review[]
export function noteReviewCall(list: readonly Review[], tool: string, input: Record<string, unknown>): Review[]
export function noteReviewAnswer(list: readonly Review[]): Review[]
export function noteReviewOutput(list: readonly Review[], command: unknown, stdout: unknown, card?: string | null, isListDone?: boolean): Review[]
export function noteReader(list: readonly Review[], agentId: string, isDone: boolean): Review[]
export function dropAbandoned(list: readonly Review[]): Review[]
export function moveCard(list: readonly Review[], from: string | null, to: string): Review[]
export function reviewState(review: Review | null): GateState
export function reviewText(review: Review): string
export function reviewBand(reviews: readonly Review[]): string[]
export function reviewOf(list: readonly Review[], url: string): Review | null
