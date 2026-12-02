const NOT_JIRA = new Set(['AES', 'ASVS', 'CIS', 'CVE', 'CWE', 'ECMA', 'GDPR', 'GHSA', 'GPT', 'HIPAA', 'HTTP', 'IEC', 'IPV', 'ISO', 'JSR', 'LTS', 'NIST', 'OWASP', 'PCI', 'PEP', 'RFC', 'RSA', 'SHA', 'SOC', 'SSL', 'TLS', 'UTF', 'WCAG'])
const GITHUB_REMOTE = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^@/]+@)?github\.com\/)([A-Za-z0-9][\w.-]*)\/([\w.-]+?)(?:\.git)?\/?$/
const GITHUB_ITEM = /^https:\/\/github\.com\/([A-Za-z0-9][\w.-]*)\/([\w.-]+)\/(?:pull|issues)\/(\d+)$/
const SPANS = /(`+)[^`]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<https?:\/\/[^>\s]+>|https?:\/\/[^\s<>()[\]`]+/g
const REFS = /(?<![\w&/#.-])(?:([A-Za-z0-9][\w.-]*\/[\w.-]+)#(\d+)|#(\d+)|([A-Z][A-Z0-9]{1,9})-(\d{1,7}))(?![\w/-])/g
const FENCE = /^\s{0,3}(`{3,}|~{3,})/

export function githubRepo(remote) {
  const match = GITHUB_REMOTE.exec(String(remote ?? '').trim())

  return match ? match[1] + '/' + match[2] : null
}

export function jiraBase(value) {
  let url

  try {
    url = new URL(String(value ?? '').trim())
  } catch {
    return null
  }

  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null

  return url.origin + url.pathname.replace(/\/+$/, '')
}

export function isJiraKey(key) {
  const match = /^([A-Z][A-Z0-9]{1,9})-\d{1,7}$/.exec(key)

  return match !== null && !NOT_JIRA.has(match[1])
}

export function refUrl(ref, ctx) {
  if (/^\d+$/.test(ref)) return ctx.repo ? 'https://github.com/' + ctx.repo + '/issues/' + ref : null
  if (isJiraKey(ref)) return ctx.jira ? ctx.jira + '/browse/' + ref : null

  return null
}

function ownerOf(repo) {
  return repo ? repo.split('/')[0].toLowerCase() : null
}

function linkRefs(text, ctx) {
  return text.replace(REFS, (whole, otherRepo, otherNumber, number, project, key) => {
    if (otherRepo !== undefined) {
      if (ownerOf(otherRepo) !== ownerOf(ctx.repo)) return whole
      return '[' + whole + '](https://github.com/' + otherRepo + '/issues/' + otherNumber + ')'
    }

    const url = refUrl(number ?? project + '-' + key, ctx)

    return url ? '[' + whole + '](' + url + ')' : whole
  })
}

function compactUrl(url) {
  const trailing = /[.,;:!?]+$/.exec(url)?.[0] ?? ''
  const bare = url.slice(0, url.length - trailing.length)
  const match = GITHUB_ITEM.exec(bare)

  return match ? '[' + match[1] + '/' + match[2] + '#' + match[3] + '](' + bare + ')' + trailing : url
}

function linkLine(line, ctx) {
  let out = ''
  let last = 0

  for (const match of line.matchAll(SPANS)) {
    out += linkRefs(line.slice(last, match.index), ctx)
    out += /^https?:/.test(match[0]) ? compactUrl(match[0]) : match[0]
    last = match.index + match[0].length
  }

  return out + linkRefs(line.slice(last), ctx)
}

export function linkify(text, ctx) {
  let fence = null

  return String(text).split('\n').map(line => {
    const open = FENCE.exec(line)

    if (fence !== null) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) fence = null
      return line
    }
    if (open) {
      fence = open[1]
      return line
    }

    return linkLine(line, ctx)
  }).join('\n')
}

export function prUrls(text) {
  return [...new Set(String(text ?? '').match(/https:\/\/github\.com\/[A-Za-z0-9][\w.-]*\/[\w.-]+\/pull\/\d+/g) ?? [])]
}
