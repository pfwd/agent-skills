// Reads a GitHub Projects board for the dashboard: its items, their PRs and the repos' milestones.
import type { Board, BoardFilter, BoardRow, Milestone, Snapshot } from '../types'
import { graphql, PR_FIELDS, REF, single, toPr, toRef } from './github'
import type { Run } from './github'
import { boardQueries, boardRow, currentMilestone, REPO, STAGE_ORDER } from './model'
import type { Config } from './model'

type Json = any

/** The review recorded for a PR, as the ticket pane keeps it. */
export type ReviewOf = (repo: string, pr: number) => Promise<{ sha: string; isClean: boolean } | undefined>

/** Items fetched per page, and pages per query, so one refresh stays bounded. */
const PAGE = 50
const MAX_PAGES = 4

const itemsQuery = (cfg: Config) => `
query($o: String!, $n: Int!, $q: String!, $after: String) {
  repositoryOwner(login: $o) { ... on ProjectV2Owner { projectV2(number: $n) { title
    items(first: ${PAGE}, after: $after, query: $q) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ${single('status', cfg.statusField)}
        content { __typename
          ... on Issue {
            number title url state body
            repository { nameWithOwner }
            milestone { title }
            blockedBy(first: 10) { nodes { ${REF} } }
            closedByPullRequestsReferences(first: 3, includeClosedPrs: true) { nodes { ...P } }
          }
          ... on PullRequest { ...P repository { nameWithOwner } milestone { title } }
        }
      }
    }
  } } }
}
${PR_FIELDS}`

const REPOS_QUERY = `
query($o: String!, $n: Int!, $after: String) {
  repositoryOwner(login: $o) { ... on ProjectV2Owner { projectV2(number: $n) {
    items(first: 100, after: $after) { pageInfo { hasNextPage endCursor }
      nodes { content { ... on Issue { repository { nameWithOwner } } ... on PullRequest { repository { nameWithOwner } } } } }
  } } }
}`

function projectOf(res: Json, cfg: Config) {
  const project = res?.data?.repositoryOwner?.projectV2
  if (!project) throw new Error(`No project ${cfg.boardNumber} found for ${cfg.boardOwner}`)

  return project
}

/** Every repo with an item on the board, when no `repos` setting names them. */
async function boardRepos(run: Run, cfg: Config): Promise<string[]> {
  const found = new Set<string>()
  let after: string | null = null
  for (let page = 0; page < 10; page++) {
    const res = await graphql(run, REPOS_QUERY, { o: cfg.boardOwner, n: cfg.boardNumber!, after })
    const items = projectOf(res, cfg).items
    for (const n of items.nodes ?? []) {
      const repo = n?.content?.repository?.nameWithOwner
      if (repo) found.add(repo)
    }
    if (!items.pageInfo?.hasNextPage) break
    after = items.pageInfo.endCursor
  }

  return [...found].sort()
}

/** The open milestones of the repos, soonest due first. */
async function openMilestones(run: Run, repos: readonly string[]): Promise<Milestone[]> {
  const named = repos.filter(r => REPO.test(r)).slice(0, 20)
  if (!named.length) return []
  const parts = named.map((repo, i) => {
    const [o = '', r = ''] = repo.split('/')

    return `m${i}: repository(owner: ${JSON.stringify(o)}, name: ${JSON.stringify(r)}) { milestones(first: 10, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) { nodes { title dueOn open: issues(states: OPEN) { totalCount } closed: issues(states: CLOSED) { totalCount } } } }`
  })
  const res = await graphql(run, `query { ${parts.join('\n')} }`, {}).catch(() => undefined)
  const out: Milestone[] = []
  named.forEach((repo, i) => {
    for (const m of res?.data?.[`m${i}`]?.milestones?.nodes ?? []) {
      out.push({ repo, title: m.title, dueOn: m.dueOn ?? undefined, open: m.open?.totalCount ?? 0, closed: m.closed?.totalCount ?? 0 })
    }
  })

  return out
}

const keyOf = (repo: string, n: number) => `${repo}#${n}`

/** The board's rows for a filter, with the repos and milestones its drop-downs offer. */
export async function fetchBoard(run: Run, cfg: Config, filter: BoardFilter, reviewOf: ReviewOf, now: number): Promise<Board> {
  if (!cfg.boardOwner || !cfg.boardNumber) throw new Error('Set boardOwner and boardNumber to the project board to list.')
  const repos = cfg.repos.length ? cfg.repos : await boardRepos(run, cfg)
  const inView = filter.repo ? repos.filter(r => r === filter.repo) : repos
  const milestones = await openMilestones(run, repos)
  const milestone =
    filter.view === 'milestone'
      ? filter.milestone || currentMilestone(milestones.filter(m => inView.includes(m.repo)))
      : undefined

  let title = ''
  let isTruncated = false
  const issues = new Map<string, Json>()
  const prs = new Map<string, Json>()
  for (const q of boardQueries(filter, now, milestone)) {
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await graphql(run, itemsQuery(cfg), { o: cfg.boardOwner, n: cfg.boardNumber, q, after })
      const project = projectOf(res, cfg)
      title = project.title ?? title
      for (const node of project.items?.nodes ?? []) {
        const c = node?.content
        const repo: string | undefined = c?.repository?.nameWithOwner
        // Draft issues have no repository; items outside the configured repos are left out.
        if (!repo || !repos.includes(repo)) continue
        const item = { ...c, status: node.status?.name }
        if (c.__typename === 'Issue') issues.set(keyOf(repo, c.number), item)
        else if (c.__typename === 'PullRequest') prs.set(keyOf(repo, c.number), item)
      }
      if (!project.items?.pageInfo?.hasNextPage) break
      after = project.items.pageInfo.endCursor
      if (page === MAX_PAGES - 1) isTruncated = true
    }
  }

  const snaps: Snapshot[] = []
  for (const it of issues.values()) {
    const repo: string = it.repository.nameWithOwner
    const linked: Json[] = it.closedByPullRequestsReferences?.nodes ?? []
    const rank = (p: Json) => (p.state === 'OPEN' ? 0 : p.state === 'MERGED' ? 1 : 2)
    const prJson = [...linked].sort((a, b) => rank(a) - rank(b) || b.number - a.number)[0]
    snaps.push(snapOf(it, repo, prJson ? toPr(prJson, repo, it.number) : undefined, false))
  }
  for (const it of prs.values()) {
    const repo: string = it.repository.nameWithOwner
    // A PR that closes an issue listed here folds into that issue's row.
    const closes: Json[] = it.closingIssuesReferences?.nodes ?? []
    if (closes.some(i => issues.has(keyOf(i.repository?.nameWithOwner ?? repo, i.number)))) continue
    snaps.push(snapOf(it, repo, toPr(it, repo, it.number), true))
  }

  const rows: BoardRow[] = []
  for (const snap of snaps) {
    const review = snap.pr ? await reviewOf(snap.repo, snap.pr.number) : undefined
    rows.push(boardRow(review ? { ...snap, reviewedSha: review.sha, reviewClean: review.isClean } : snap, cfg))
  }

  return { title, rows: sortRows(rows), repos, milestones, milestone, isTruncated, fetchedAt: now }
}

function snapOf(it: Json, repo: string, pr: ReturnType<typeof toPr> | undefined, isPr: boolean): Snapshot {
  return {
    repo,
    number: it.number,
    title: it.title ?? '',
    url: it.url ?? '',
    state: it.state ?? 'UNKNOWN',
    body: it.body ?? '',
    labels: [],
    assignees: [],
    board: it.status ? { status: it.status } : undefined,
    subIssues: [],
    blockedBy: (it.blockedBy?.nodes ?? []).map((n: Json) => toRef(n)),
    blocking: [],
    mentioned: [],
    pr,
    isPr: isPr || undefined,
    milestone: it.milestone?.title,
    fetchedAt: 0,
  }
}

/** Open work first, in lifecycle order (furthest along first), then the rest by repo and number. */
export function sortRows(rows: readonly BoardRow[]): BoardRow[] {
  const order: readonly string[] = STAGE_ORDER
  const at = (r: BoardRow) => {
    const i = order.indexOf(r.stage)

    return i < 0 ? order.length : i
  }
  const isOpen = (r: BoardRow) => r.state === 'OPEN'

  return [...rows].sort(
    (a, b) =>
      Number(isOpen(b)) - Number(isOpen(a)) ||
      at(b) - at(a) ||
      a.repo.localeCompare(b.repo) ||
      b.number - a.number,
  )
}
