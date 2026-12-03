export type LinkContext = { repo: string | null; jira: string | null }

export function githubRepo(remote: string | null | undefined): string | null
export function jiraBase(value: string | null | undefined): string | null
export function isJiraKey(key: string): boolean
export function refUrl(ref: string, ctx: LinkContext): string | null
export function linkify(text: string, ctx: LinkContext): string
export function prUrls(text: string | null | undefined): string[]
