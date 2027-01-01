// Reads an issue, its PR and the local checkout through `gh` and `git`.
import type { Check, PullRequest, Ref, Snapshot, Target, Thread } from '../types'
import { dependencyRefs, repoFromRemote } from './model'
import type { Config } from './model'

export type Run = (argv: string[], cwd?: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>

/**
 * The PR fields the panes read. `withChecks` adds each check's timings, link and job for the
 * ticket's CI section; the dashboard's rows don't draw them, so their queries leave them out.
 */
const prFields = (withChecks: boolean) => `
fragment P on PullRequest {
  number title url state isDraft body baseRefName headRefName headRefOid
  repository { nameWithOwner }
  mergeable mergeStateStatus reviewDecision
  closingIssuesReferences(first: 10) { nodes { number repository { nameWithOwner } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state
    contexts(first: 60) { nodes { __typename
      ... on CheckRun { name conclusion status ${withChecks ? 'startedAt completedAt detailsUrl databaseId checkSuite { app { slug } }' : ''} }
      ... on StatusContext { context state ${withChecks ? 'targetUrl' : ''} } } } } } } }
  reviewThreads(first: 60) { nodes { isResolved path
    comments(first: 1) { nodes { body author { login } } } } }
}`

/** The ticket's PR fields, with each check's detail. */
export const PR_FIELDS = prFields(true)
/** The dashboard rows' PR fields, without it. */
export const PR_ROW_FIELDS = prFields(false)

export const REF = 'number title state repository { nameWithOwner }'

export const single = (alias: string, field: string) =>
  `${alias}: fieldValueByName(name: ${JSON.stringify(field)}) { ... on ProjectV2ItemFieldSingleSelectValue { name } }`

const boardFields = (cfg: Config) => `projectItems(first: 5) { nodes { project { title }
        ${single('status', cfg.statusField)}
        ${cfg.extraField ? single('extra', cfg.extraField) : ''} } }`

// A PR followed on its own: the PR stands where the issue would.
const prQuery = (cfg: Config, withBoard: boolean) => `
query($o: String!, $r: String!, $n: Int!) {
  repository(owner: $o, name: $r) {
    pullRequest(number: $n) {
      ...P
      labels(first: 15) { nodes { name } }
      assignees(first: 5) { nodes { login } }
      milestone { title }
      ${withBoard ? boardFields(cfg) : ''}
    }
  }
}
${PR_FIELDS}`

// The board needs the token's project scope: without it the query is sent again without the board.
const issueQuery = (cfg: Config, withBoard: boolean) => `
query($o: String!, $r: String!, $n: Int!, $b: String!, $hasB: Boolean!) {
  repository(owner: $o, name: $r) {
    issue(number: $n) {
      title url state body
      milestone { title }
      labels(first: 15) { nodes { name } }
      assignees(first: 5) { nodes { login } }
      parent { ${REF} }
      subIssues(first: 40) { nodes { ${REF} } }
      blockedBy(first: 20) { nodes { ${REF} } }
      blocking(first: 20) { nodes { ${REF} } }
      ${withBoard ? boardFields(cfg) : ''}
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { ...P } }
    }
    byBranch: pullRequests(headRefName: $b, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) @include(if: $hasB) { nodes { ...P } }
  }
}
${PR_FIELDS}`

const PR_TO_ISSUE = `
query($o: String!, $r: String!, $n: Int!) {
  repository(owner: $o, name: $r) { pullRequest(number: $n) { headRefName
    closingIssuesReferences(first: 1) { nodes { number repository { nameWithOwner } } } } }
}`

type Json = any

export async function graphql(run: Run, query: string, vars: Record<string, string | number | boolean | null>): Promise<Json> {
  const argv = ['gh', 'api', 'graphql', '-f', `query=${query}`]
  // Strings go as strings (-f); numbers, booleans and null are typed by gh (-F).
  for (const [k, v] of Object.entries(vars)) argv.push(typeof v === 'string' ? '-f' : '-F', `${k}=${v === null ? 'null' : v}`)
  const out = await run(argv)
  let parsed: Json
  try {
    parsed = JSON.parse(out.stdout)
  } catch {
    throw new Error((out.stderr || out.stdout || `gh exited ${out.exitCode}`).trim().split('\n')[0])
  }
  if (parsed.errors?.length && !parsed.data) throw new Error(parsed.errors[0].message)

  return parsed
}

export const toRef = (n: Json, isPr = false): Ref => ({
  repo: n.repository?.nameWithOwner ?? '',
  number: n.number,
  title: n.title ?? '',
  state: n.state ?? 'UNKNOWN',
  isPr,
})

export function toPr(p: Json, repo: string, issue: number): PullRequest {
  const rollup = p.commits?.nodes?.[0]?.commit?.statusCheckRollup
  const contexts: Json[] = rollup?.contexts?.nodes ?? []
  const failing: string[] = []
  const pending: string[] = []
  const checkList: Check[] = []
  for (const c of contexts) {
    const name = c.name ?? c.context
    const verdict = c.__typename === 'CheckRun' ? (c.status === 'COMPLETED' ? c.conclusion : 'PENDING') : c.state
    const ran = c.startedAt && c.completedAt ? Math.round((Date.parse(c.completedAt) - Date.parse(c.startedAt)) / 1000) : undefined
    // Only a GitHub Actions job has a log `gh run view --job` can fetch.
    const isActions = c.__typename === 'CheckRun' && c.checkSuite?.app?.slug === 'github-actions' && typeof c.databaseId === 'number'
    checkList.push({
      name,
      state: verdict ?? 'UNKNOWN',
      seconds: Number.isFinite(ran) && ran! >= 0 ? ran : undefined,
      url: c.detailsUrl ?? c.targetUrl ?? undefined,
      jobId: isActions ? c.databaseId : undefined,
    })
    if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(verdict)) failing.push(name)
    else if (['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING'].includes(verdict)) pending.push(name)
  }
  const unresolved: Thread[] = (p.reviewThreads?.nodes ?? [])
    .filter((t: Json) => !t.isResolved)
    .map((t: Json) => ({
      path: t.path ?? '',
      author: t.comments?.nodes?.[0]?.author?.login ?? '',
      text: (t.comments?.nodes?.[0]?.body ?? '').replace(/\s+/g, ' ').slice(0, 160),
    }))
  const body: string = p.body ?? ''

  return {
    number: p.number,
    title: p.title,
    url: p.url,
    state: p.state,
    isDraft: p.isDraft,
    base: p.baseRefName,
    head: p.headRefName,
    headSha: p.headRefOid,
    mergeable: p.mergeable,
    mergeState: p.mergeStateStatus,
    reviewDecision: p.reviewDecision ?? null,
    checks: rollup?.state ?? null,
    failing,
    pending,
    checkList,
    repo: p.repository?.nameWithOwner,
    unresolved,
    hasTesting: /^#{1,4}\s*Testing\b/im.test(body),
    closesIssue:
      (p.closingIssuesReferences?.nodes ?? []).some(
        (i: Json) => i.number === issue && i.repository?.nameWithOwner === repo,
      ) || new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${issue}\\b`, 'i').test(body),
    above: [],
  }
}

/** A PR number to the issue it closes (and its branch); undefined when it closes none. */
export async function issueForPr(run: Run, repo: string, pr: number): Promise<{ repo: string; number: number; branch?: string } | undefined> {
  const [o = '', r = ''] = repo.split('/')
  const res = await graphql(run, PR_TO_ISSUE, { o, r, n: pr })
  const p = res.data?.repository?.pullRequest
  const i = p?.closingIssuesReferences?.nodes?.[0]
  if (i) return { repo: i.repository.nameWithOwner, number: i.number, branch: p.headRefName }
  const m = String(p?.headRefName ?? '').match(/^(\d+)-/)

  return m ? { repo, number: Number(m[1]), branch: p.headRefName } : undefined
}

// Lists each folder the glob matches with the branch checked out there. The glob is
// handed over as an argument and expanded by compgen, so it is never run as code.
const WORKTREES_SCRIPT =
  'n=0; while IFS= read -r x; do [ -d "$x" ] || continue; n=1; ' +
  'b=$(git -C "$x" rev-parse --abbrev-ref HEAD 2>/dev/null) && printf "%s\\t%s\\n" "$x" "$b"; ' +
  'done < <(compgen -G "$1"); [ $n -eq 1 ] || exit 3'

/** Which worktree folder matching the glob holds `branch`. */
async function worktreeHolding(run: Run, cwd: string, glob: string, branch: string): Promise<string | null | undefined> {
  if (!glob) return undefined
  const out = await run(['bash', '-c', WORKTREES_SCRIPT, 'worktrees', glob], cwd).catch(() => undefined)
  if (!out || out.exitCode !== 0) return undefined
  for (const line of out.stdout.split('\n')) {
    const [dir, b] = line.split('\t')
    if (dir && b?.trim() === branch) return dir.replace(/\/$/, '')
  }

  return null
}

export async function fetchSnapshot(run: Run, target: Target, cwd: string, cfg: Config, reviewedSha?: string): Promise<Snapshot> {
  const [o = '', r = ''] = target.repo.split('/')
  const isPr = !!target.isPr
  const vars: Record<string, string | number | boolean> = isPr
    ? { o, r, n: target.number }
    : { o, r, n: target.number, b: target.branch ?? '', hasB: !!target.branch }
  const query = isPr ? prQuery : issueQuery
  const nodeOf = (res: Json) => (isPr ? res?.data?.repository?.pullRequest : res?.data?.repository?.issue)
  let res = await graphql(run, query(cfg, true), vars).catch(() => undefined)
  if (!nodeOf(res) || res.errors?.length) {
    const bare = await graphql(run, query(cfg, false), vars)
    // Keep the board's partial answer only when the bare query adds nothing.
    if (nodeOf(bare) || !res) res = bare
  }
  const issue = nodeOf(res)
  if (!issue) throw new Error(res.errors?.[0]?.message ?? `${target.repo}#${target.number} not found`)

  let pr: PullRequest | undefined
  if (isPr) {
    pr = toPr(issue, target.repo, target.number)
  } else {
    const linked: Json[] = issue.closedByPullRequestsReferences?.nodes ?? []
    const byBranch: Json[] = res.data.repository.byBranch?.nodes ?? []
    const rank = (p: Json) => (p.state === 'OPEN' ? 0 : p.state === 'MERGED' ? 1 : 2)
    const prJson = [...byBranch, ...linked.sort((a, b) => rank(a) - rank(b) || b.number - a.number)][0]
    pr = prJson ? toPr(prJson, target.repo, target.number) : undefined
  }

  // Second round: the stack around the PR, and the state of refs the Dependencies section names.
  const deps = dependencyRefs(issue.body ?? '', target.repo)
  const parts: string[] = []
  // Every name and number goes as a variable, never into the query text.
  const vals: Record<string, string | number> = {}
  const decls: string[] = []
  const v = (name: string, type: 'String!' | 'Int!', value: string | number) => {
    vals[name] = value
    decls.push(`$${name}: ${type}`)

    return `$${name}`
  }
  deps.forEach((d, i) => {
    const [dOwner = '', dName = ''] = d.repo.split('/')
    parts.push(
      `d${i}: repository(owner: ${v(`do${i}`, 'String!', dOwner)}, name: ${v(`dn${i}`, 'String!', dName)}) { issueOrPullRequest(number: ${v(`dx${i}`, 'Int!', d.number)}) { __typename ... on Issue { number title state } ... on PullRequest { number title state } } }`,
    )
  })
  if (pr) {
    const stackBits = [
      `above: pullRequests(baseRefName: ${v('head', 'String!', pr.head)}, states: OPEN, first: 10) { nodes { number title state } }`,
    ]
    if (!cfg.trunks.includes(pr.base)) {
      // The newest PR from that branch: a reused branch name can have older, merged ones.
      stackBits.push(
        `below: pullRequests(headRefName: ${v('base', 'String!', pr.base)}, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number title state } }`,
      )
    }
    parts.push(`stack: repository(owner: ${v('so', 'String!', o)}, name: ${v('sr', 'String!', r)}) { ${stackBits.join(' ')} }`)
  }
  const mentioned: Ref[] = deps.map(d => ({ ...d, title: '', state: 'UNKNOWN', isPr: false }))
  if (parts.length) {
    const more = await graphql(run, `query(${decls.join(', ')}) { ${parts.join('\n')} }`, vals).catch(() => undefined)
    const data = more?.data ?? {}
    deps.forEach((d, i) => {
      const node = data[`d${i}`]?.issueOrPullRequest
      if (node) mentioned[i] = { repo: d.repo, number: d.number, title: node.title, state: node.state, isPr: node.__typename === 'PullRequest' }
    })
    if (pr && data.stack) {
      pr.above = (data.stack.above?.nodes ?? []).map((n: Json) => ({ ...toRef(n, true), repo: target.repo }))
      const below = data.stack.below?.nodes?.[0]
      if (below) pr.below = { ...toRef(below, true), repo: target.repo }
    }
  }

  const item = (issue.projectItems?.nodes ?? []).find((n: Json) => n && (n.status || n.extra))
  const branch = pr?.head ?? target.branch

  return {
    repo: target.repo,
    number: target.number,
    title: issue.title,
    url: issue.url,
    state: issue.state,
    body: issue.body ?? '',
    labels: (issue.labels?.nodes ?? []).map((l: Json) => l.name),
    assignees: (issue.assignees?.nodes ?? []).map((a: Json) => a.login),
    board: item
      ? { status: item.status?.name, extra: item.extra?.name ? { name: cfg.extraField, value: item.extra.name } : undefined }
      : undefined,
    parent: issue.parent ? toRef(issue.parent) : undefined,
    subIssues: (issue.subIssues?.nodes ?? []).map((n: Json) => toRef(n)),
    blockedBy: (issue.blockedBy?.nodes ?? []).map((n: Json) => toRef(n)),
    blocking: (issue.blocking?.nodes ?? []).map((n: Json) => toRef(n)),
    mentioned,
    pr,
    worktree: branch ? await worktreeHolding(run, cwd, cfg.worktreeGlob, branch) : undefined,
    reviewedSha,
    isPr: isPr || undefined,
    milestone: issue.milestone?.title,
    fetchedAt: Date.now(),
  }
}

/** The issue a checkout's feature branch is for. */
export async function targetFromDir(run: Run, dir: string): Promise<Omit<Target, 'isPinned'> | undefined> {
  const branch = await run(['git', '-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']).catch(() => undefined)
  const m = branch?.exitCode === 0 ? branch.stdout.trim().match(/^(\d+)-[a-z0-9-]+$/) : null
  if (!m) return undefined
  const remote = await run(['git', '-C', dir, 'remote', 'get-url', 'origin']).catch(() => undefined)
  const repo = remote?.exitCode === 0 ? repoFromRemote(remote.stdout) : undefined

  return repo ? { repo, number: Number(m[1]), branch: branch!.stdout.trim() } : undefined
}

export async function repoOfDir(run: Run, dir: string): Promise<string | undefined> {
  const remote = await run(['git', '-C', dir, 'remote', 'get-url', 'origin']).catch(() => undefined)

  return remote?.exitCode === 0 ? repoFromRemote(remote.stdout) : undefined
}
