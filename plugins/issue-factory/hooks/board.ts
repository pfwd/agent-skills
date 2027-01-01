// Reads a GitHub Projects board for the dashboard: its items, their PRs and the repos' milestones.
import type { Board, BoardFilter, BoardRow, Milestone, ReleasePr, RepoRelease, Snapshot } from '../types'
import { graphql, PR_ROW_FIELDS, REF, single, toPr, toRef } from './github'
import type { Run } from './github'
import { boardQueries, boardRow, currentMilestone, filterableMilestone, groupPrs, nextVersion, REPO, semver, STAGE_ORDER } from './model'
import type { Config, Section } from './model'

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
            blockedBy(first: 20) { nodes { ${REF} } }
            closedByPullRequestsReferences(first: 3, includeClosedPrs: true) { nodes { ...P } }
          }
          ... on PullRequest { ...P repository { nameWithOwner } milestone { title } }
        }
      }
    }
  } } }
}
${PR_ROW_FIELDS}`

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

/**
 * One query of several aliased parts, every value passed as a variable, never spliced into
 * the query text. Each part gets its own `$name<i>` variables.
 */
async function aliased(run: Run, count: number, vars: (i: number) => Record<string, string>, part: (i: number) => string): Promise<Json> {
  if (!count) return { data: {} }
  const all: Record<string, string> = {}
  const decls: string[] = []
  for (let i = 0; i < count; i++) {
    for (const [k, v] of Object.entries(vars(i))) {
      all[`${k}${i}`] = v
      decls.push(`$${k}${i}: String!`)
    }
  }

  return graphql(run, `query(${decls.join(', ')}) { ${Array.from({ length: count }, (_, i) => part(i)).join('\n')} }`, all)
}

// Discovering the board's repos pages through every item, so it is done once in a while.
let discovered: { key: string; repos: string[]; at: number } | undefined
const DISCOVERY_MS = 30 * 60_000

/** Every repo with an item on the board, when no `repos` setting names them. */
export async function boardRepos(run: Run, cfg: Config, now: number): Promise<string[]> {
  const key = `${cfg.boardOwner}/${cfg.boardNumber}`
  if (discovered && discovered.key === key && now - discovered.at < DISCOVERY_MS) return discovered.repos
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
  const repos = [...found].sort()
  discovered = { key, repos, at: now }

  return repos
}

/** The open milestones of the repos, soonest due first. */
async function openMilestones(run: Run, repos: readonly string[]): Promise<Milestone[]> {
  const named = repos.filter(r => REPO.test(r)).slice(0, 20)
  if (!named.length) return []
  const res = await aliased(
    run,
    named.length,
    i => {
      const [o = '', r = ''] = named[i]!.split('/')

      return { o, r }
    },
    i =>
      `m${i}: repository(owner: $o${i}, name: $r${i}) { milestones(first: 10, states: OPEN, orderBy: { field: DUE_DATE, direction: ASC }) { nodes { title dueOn open: issues(states: OPEN) { totalCount } closed: issues(states: CLOSED) { totalCount } } } }`,
  )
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
  const repos = cfg.repos.length ? cfg.repos : await boardRepos(run, cfg, now)
  const inView = filter.repo ? repos.filter(r => r === filter.repo) : repos
  // Milestones are needed only to pick one, in milestone view.
  const milestones = filter.view === 'milestone' ? await openMilestones(run, repos) : []
  const milestone =
    filter.view === 'milestone'
      ? filter.milestone || currentMilestone(milestones.filter(m => inView.includes(m.repo)))
      : undefined
  // A title GitHub's filter can't quote is matched here instead, over every item.
  const askFor = milestone !== undefined && filterableMilestone(milestone) ? milestone : undefined
  const queries = filter.view === 'milestone' && milestone !== undefined && !askFor
    ? boardQueries({ ...filter, view: 'all' }, now)
    : boardQueries(filter, now, askFor)

  let title = ''
  let isTruncated = false
  const issues = new Map<string, Json>()
  const prs = new Map<string, Json>()
  for (const q of queries) {
    let after: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await graphql(run, itemsQuery(cfg), { o: cfg.boardOwner, n: cfg.boardNumber, q, after })
      const project = projectOf(res, cfg)
      title = project.title ?? title
      for (const node of project.items?.nodes ?? []) {
        const c = node?.content
        const repo: string | undefined = c?.repository?.nameWithOwner
        // Draft issues have no repository; items outside the configured repos, the repo picked
        // or the milestone shown are left out, whatever the project filter returned.
        if (!repo || !repos.includes(repo) || (filter.repo && repo !== filter.repo)) continue
        if (milestone !== undefined && c?.milestone?.title !== milestone) continue
        const item = { ...c, status: node.status?.name }
        if (c.__typename === 'Issue') issues.set(keyOf(repo, c.number), item)
        else if (c.__typename === 'PullRequest') prs.set(keyOf(repo, c.number), item)
      }
      if (!project.items?.pageInfo?.hasNextPage) break
      after = project.items.pageInfo.endCursor
      if (page === MAX_PAGES - 1) isTruncated = true
    }
  }

  const rows = await rowsOf(run, cfg, issues, prs, reviewOf)

  return { title, rows: sortRows(rows), repos, milestones, milestone, filter, isTruncated, fetchedAt: now }
}

/**
 * Rows for fetched issues and PRs (by `owner/name#n`): a PR that closes a listed issue folds
 * into its row, a PR whose issue isn't listed opens that issue, one that closes none stands alone.
 */
async function rowsOf(run: Run, cfg: Config, issues: Map<string, Json>, prs: Map<string, Json>, reviewOf: ReviewOf): Promise<BoardRow[]> {
  const snaps: Snapshot[] = []
  for (const it of issues.values()) {
    const repo: string = it.repository.nameWithOwner
    const linked: Json[] = it.closedByPullRequestsReferences?.nodes ?? []
    const rank = (p: Json) => (p.state === 'OPEN' ? 0 : p.state === 'MERGED' ? 1 : 2)
    const prJson = [...linked].sort((a, b) => rank(a) - rank(b) || b.number - a.number)[0]
    snaps.push(snapOf(it, repo, prJson ? toPr(prJson, repo, it.number) : undefined, false))
  }
  // The issue each PR row opens: the first it closes, for a PR whose issue isn't listed here.
  const opens = new Map<Snapshot, { repo: string; number: number }>()
  for (const it of prs.values()) {
    const repo: string = it.repository.nameWithOwner
    // A PR that closes an issue listed here folds into that issue's row.
    const closes: Json[] = it.closingIssuesReferences?.nodes ?? []
    const closing = closes.map(i => ({ repo: i.repository?.nameWithOwner ?? repo, number: i.number }))
    if (closing.some(i => issues.has(keyOf(i.repo, i.number)))) continue
    const snap = snapOf(it, repo, toPr(it, repo, it.number), true)
    if (closing[0]) opens.set(snap, closing[0])
    snaps.push(snap)
  }

  await fillStacks(run, cfg, snaps)
  const rows: BoardRow[] = []
  for (const snap of snaps) {
    const review = snap.pr ? await reviewOf(snap.repo, snap.pr.number) : undefined
    const row = boardRow(review ? { ...snap, reviewedSha: review.sha, reviewClean: review.isClean } : snap, cfg)
    const issue = opens.get(snap)
    rows.push(issue ? { ...row, opens: issue } : row)
  }

  return rows
}

const searchQuery = `
query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: ${PAGE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { __typename
      ... on Issue {
        number title url state body
        repository { nameWithOwner }
        milestone { title }
        blockedBy(first: 20) { nodes { ${REF} } }
        closedByPullRequestsReferences(first: 3, includeClosedPrs: true) { nodes { ...P } }
      }
      ... on PullRequest { ...P repository { nameWithOwner } milestone { title } }
    }
  }
}
${PR_ROW_FIELDS}`

/** Pages of a search, so one refresh stays bounded. */
const SEARCH_PAGES = 2

/**
 * A search section's rows: its query, narrowed by the search box and the repo picked, across any
 * repo the token can read. The repo drop-down offers the `repos` setting, or the repos found.
 */
export async function fetchSearch(run: Run, cfg: Config, filter: BoardFilter, section: Section, reviewOf: ReviewOf, now: number): Promise<Board> {
  // The repos setting narrows the search on GitHub too, so its matches aren't crowded out by others.
  const scope = filter.repo && REPO.test(filter.repo) ? `repo:${filter.repo}` : cfg.repos.map(r => `repo:${r}`).join(' ')
  const q = [section.query, scope, filter.text.trim()].filter(Boolean).join(' ')
  const issues = new Map<string, Json>()
  const prs = new Map<string, Json>()
  let isTruncated = false
  let after: string | null = null
  for (let page = 0; page < SEARCH_PAGES; page++) {
    const res = await graphql(run, searchQuery, { q, after })
    const search = res?.data?.search
    if (!search) throw new Error(res?.errors?.[0]?.message ?? `The search for ${section.name} failed`)
    for (const c of search.nodes ?? []) {
      const repo: string | undefined = c?.repository?.nameWithOwner
      if (!repo || (filter.repo && repo !== filter.repo)) continue
      if (cfg.repos.length && !cfg.repos.includes(repo)) continue
      if (c.__typename === 'Issue') issues.set(keyOf(repo, c.number), c)
      else if (c.__typename === 'PullRequest') prs.set(keyOf(repo, c.number), c)
    }
    if (!search.pageInfo?.hasNextPage) break
    after = search.pageInfo.endCursor
    if (page === SEARCH_PAGES - 1) isTruncated = true
  }
  const rows = await rowsOf(run, cfg, issues, prs, reviewOf)
  const found = [...new Set(rows.map(r => r.repo))].sort()
  const repos = cfg.repos.length ? cfg.repos : [...new Set([...found, ...(filter.repo ? [filter.repo] : [])])].sort()

  return { title: section.name, rows: sortRows(rows), repos, milestones: [], filter, isTruncated, fetchedAt: now }
}

/**
 * The PR below each stacked PR (one whose base is not a trunk), so the verdict can wait for it as
 * the ticket pane's does. One query for them all.
 */
async function fillStacks(run: Run, cfg: Config, snaps: readonly Snapshot[]) {
  const stacked = snaps.filter(s => s.pr && s.pr.state === 'OPEN' && !cfg.trunks.includes(s.pr.base) && REPO.test(s.repo))
  if (!stacked.length) return
  const res = await aliased(
    run,
    stacked.length,
    i => {
      const s = stacked[i]!
      const [o = '', r = ''] = s.repo.split('/')

      return { o, r, h: s.pr!.base }
    },
    i => `s${i}: repository(owner: $o${i}, name: $r${i}) { pullRequests(headRefName: $h${i}, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number title state } } }`,
  ).catch(() => undefined)
  stacked.forEach((s, i) => {
    const below = res?.data?.[`s${i}`]?.pullRequests?.nodes?.[0]
    if (below) s.pr!.below = { ...toRef(below, true), repo: s.repo }
    // Unread, the PR below is taken as unmerged: the verdict waits rather than says ready.
    else if (!res) s.pr!.below = { repo: s.repo, number: 0, title: s.pr!.base, state: 'UNKNOWN', isPr: true }
  })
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

/** PRs fetched per repo for the release view. */
const RELEASE_PRS = 50

/**
 * Each repo's unreleased work: the PRs merged into its release branch (the `releaseBranch`
 * setting, or its default branch) since its latest release, or latest tag when it has none,
 * grouped by label, with the next version suggested. Names go as variables.
 */
export async function fetchReleases(run: Run, cfg: Config, repos: readonly string[]): Promise<RepoRelease[]> {
  const named = repos.filter(r => REPO.test(r)).slice(0, MAX_RELEASE_REPOS)
  if (!named.length) return []
  const split = (repo: string) => {
    const [o = '', r = ''] = repo.split('/')

    return { o, r }
  }
  const info = await aliased(
    run,
    named.length,
    i => split(named[i]!),
    i =>
      `r${i}: repository(owner: $o${i}, name: $r${i}) { defaultBranchRef { name }
        releases(first: 20, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { tagName createdAt isDraft isPrerelease } }
        refs(refPrefix: "refs/tags/", first: 20, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) { nodes { name
          target { __typename ... on Commit { committedDate } ... on Tag { target { ... on Commit { committedDate } } } } } } }`,
  )
  const bases = named.map((repo, i) => {
    const node = info?.data?.[`r${i}`]
    if (!node) return { repo, branch: cfg.releaseBranch, error: info?.errors?.[0]?.message ?? 'not found' }
    // A draft (as release-drafter keeps for the next version) or a prerelease isn't a release.
    const published: Json[] = (node.releases?.nodes ?? []).filter((r: Json) => r && !r.isDraft && !r.isPrerelease)
    const tags = (node.refs?.nodes ?? [])
      .map((t: Json) => ({ name: t?.name as string, date: (t?.target?.committedDate ?? t?.target?.target?.committedDate) as string | undefined }))
      .filter((t: { name: string; date?: string }) => t.name && t.date)
    // The highest version, not the newest: a backport released after it isn't where the branch stands.
    const release = highest(published.map(r => ({ name: r.tagName as string, date: r.createdAt as string })))
    const tag = highest(tags as { name: string; date: string }[])
    const since = release ? { tag: release.name, date: release.date, isRelease: true } : tag ? { tag: tag.name, date: tag.date, isRelease: false } : undefined

    return { repo, branch: cfg.releaseBranch || node.defaultBranchRef?.name || 'main', since }
  })

  const asked = bases.filter(b => !('error' in b))
  const queryOf = (b: (typeof asked)[number]) => {
    // The release's own time, so PRs merged earlier that day (in the release) aren't counted.
    const merged = b.since ? ` merged:>${b.since.date}` : ''

    return `repo:${b.repo} is:pr is:merged base:${b.branch}${merged}`
  }
  const labelled = (labels: readonly string[]) => (labels.length ? ` label:${labels.map(l => JSON.stringify(l)).join(',')}` : '')
  // Three searches a repo: the PRs listed, and how many carry a major or a minor label, so a bump
  // is seen even among PRs past the ones listed.
  const found = await aliased(
    run,
    asked.length * 3,
    i => {
      const b = asked[Math.floor(i / 3)]!
      const kind = i % 3

      return { q: queryOf(b) + (kind === 1 ? labelled(cfg.majorLabels) : kind === 2 ? labelled(cfg.minorLabels) : '') }
    },
    i =>
      i % 3 === 0
        ? `s${i}: search(type: ISSUE, query: $q${i}, first: ${RELEASE_PRS}) { issueCount nodes { ... on PullRequest { number title url mergedAt labels(first: 10) { nodes { name } } } } }`
        : `s${i}: search(type: ISSUE, query: $q${i}, first: 1) { issueCount }`,
  )

  return bases.map(b => {
    if ('error' in b) return { repo: b.repo, branch: b.branch, groups: [], count: 0, isTruncated: false, error: b.error }
    const at = asked.indexOf(b) * 3
    const search = found?.data?.[`s${at}`]
    if (!search) return { repo: b.repo, branch: b.branch, since: b.since, groups: [], count: 0, isTruncated: false, error: found?.errors?.[0]?.message ?? 'the search failed' }
    const after = b.since ? Date.parse(b.since.date) : -Infinity
    const prs: ReleasePr[] = (search.nodes ?? [])
      .filter((n: Json) => n?.number && Date.parse(n.mergedAt) > after)
      .map((n: Json) => ({ number: n.number, title: n.title, url: n.url, labels: (n.labels?.nodes ?? []).map((l: Json) => l.name) }))
    const isTruncated = (search.issueCount ?? 0) > RELEASE_PRS
    // Listed in full, the PRs themselves say the bump; cut short, the label counts do.
    const majors = found?.data?.[`s${at + 1}`]?.issueCount
    const minors = found?.data?.[`s${at + 2}`]?.issueCount
    // A count that didn't come back can't say there's no bump: then suggest nothing.
    const isCounted = typeof majors === 'number' && typeof minors === 'number'
    const bumps = isTruncated
      ? [
          ...((found?.data?.[`s${at + 1}`]?.issueCount ?? 0) > 0 ? [{ labels: cfg.majorLabels.slice(0, 1) }] : []),
          ...((found?.data?.[`s${at + 2}`]?.issueCount ?? 0) > 0 ? [{ labels: cfg.minorLabels.slice(0, 1) }] : []),
          { labels: [] },
        ]
      : prs

    return {
      repo: b.repo,
      branch: b.branch,
      since: b.since,
      groups: groupPrs(prs, cfg.releaseGroups),
      count: prs.length,
      isTruncated,
      next: isTruncated && !isCounted ? undefined : nextVersion(b.since?.tag, bumps, cfg.majorLabels, cfg.minorLabels),
    }
  })
}

/** Repos the release view looks at, at most. */
export const MAX_RELEASE_REPOS = 20

/** The one with the highest semantic version; with none that parse, the first (the newest). */
function highest<T extends { name: string }>(items: readonly T[]): T | undefined {
  let best: { item: T; v: number[] } | undefined
  for (const item of items) {
    const v = semver(item.name)
    if (v && (!best || v[0]! > best.v[0]! || (v[0] === best.v[0] && (v[1]! > best.v[1]! || (v[1] === best.v[1] && v[2]! > best.v[2]!))))) best = { item, v }
  }

  return best?.item ?? items[0]
}
