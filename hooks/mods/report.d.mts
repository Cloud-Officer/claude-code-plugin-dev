export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info'
export type SeverityCounts = Record<Severity, number>

export const SEVERITIES: readonly Severity[]
export function findReport(text: string | null | undefined): SeverityCounts | null
export function headline(counts: SeverityCounts): string
export function cardTitle(text: string | undefined): string | null
