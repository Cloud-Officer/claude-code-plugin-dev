import type { Board, BoardGroup, BoardItem, BoardStatus } from './state'

export type BoardInput = { action: 'set'; title: string; groups: BoardGroup[] } | { action: 'update'; updates: BoardItem[] }
export type BoardLine = { kind: 'title' | 'rule' | 'group' | 'blank'; text: string } | { kind: 'item'; text: string; status: BoardStatus }

export const TOOL: 'progress_board'
export const TOOL_ID: 'mcp__co-dev__progress_board'
export const STATUSES: readonly BoardStatus[]
export const DESCRIPTION: string
export const INPUT_SCHEMA: Record<string, unknown>
export function parseInput(e: Record<string, unknown>): BoardInput | string
export function applyUpdates(board: Board, updates: readonly BoardItem[]): Board | string
export function boardLines(board: Board): BoardLine[]
export function boardText(board: Board): string
export function statusColor(status: BoardStatus): string | undefined
export function boardItems(board: Board | null): BoardItem[]
export function isSettled(status: BoardStatus): boolean
export function isBoardActive(board: Board | null): boolean
