// Pure logic: no `$`, so the tests exercise it directly.
import type { BoardFilter, BoardRow, Milestone, Snapshot, Target } from '../types'

export type StageState = 'done' | 'current' | 'warn' | 'todo' | 'skip'
export type Stage = { label: string; state: StageState; note?: string }
export type Check = { label: string; ok: boolean | null; note?: string }

/** The plugin's settings, read from its userConfig options. */
export type Config = {
  trunks: string[]
  statusField: string
  todoStatus: string
  doneStatus: string
  extraField: string
  worktreeGlob: string
  /** Title markers saying the issue isn't ready to plan yet, e.g. `[Needs decision]`. */
  holdMarkers: string[]
  /** The GitHub Projects board the dashboard lists: its owner (organisation or user) and number. */
  boardOwner: string
  boardNumber?: number
  /** The repos the dashboard offers and lists, `owner/name`; empty, every repo on the board. */
  repos: string[]
  /** The dashboard's saved GitHub searches, each a tab beside the board's. */
  sections: Section[]
  /** The branch the release view compares; empty, each repo's default branch. */
  releaseBranch: string
  /** How the release view groups PRs by label, in order. */
  releaseGroups: { name: string; labels: string[] }[]
  /** Labels that make the next version a major or a minor bump. */
  majorLabels: string[]
  minorLabels: string[]
}

/** The tab that lists each repo's unreleased PRs. */
export const RELEASES_SECTION = 'Releases'

export const DEFAULT_RELEASE_GROUPS = [
  { name: 'Features', labels: ['feature', 'enhancement'] },
  { name: 'Fixes', labels: ['bug', 'fix'] },
  { name: 'Maintenance', labels: ['chore', 'dependencies', 'docs', 'documentation', 'refactor'] },
]

/** `Name=label,label; Name=label`: empty, the defaults; a pair with no name or labels is dropped. */
export function parseGroups(setting: string): { name: string; labels: string[] }[] {
  if (!setting.trim()) return DEFAULT_RELEASE_GROUPS
  const out: { name: string; labels: string[] }[] = []
  for (const pair of setting.split(';')) {
    const at = pair.indexOf('=')
    const name = at < 0 ? '' : pair.slice(0, at).trim()
    const labels = at < 0 ? [] : list(pair.slice(at + 1)).map(l => l.toLowerCase())
    if (name && labels.length && !out.some(g => g.name === name)) out.push({ name, labels })
  }

  return out
}

/** PRs by group, in the groups' order (a PR in the first group it matches), then Other. */
export function groupPrs<T extends { labels: string[] }>(prs: readonly T[], groups: readonly { name: string; labels: string[] }[]) {
  const out = groups.map(g => ({ name: g.name, prs: [] as T[] }))
  const other: T[] = []
  for (const pr of prs) {
    const labels = pr.labels.map(l => l.toLowerCase())
    const at = groups.findIndex(g => g.labels.some(l => labels.includes(l)))
    if (at < 0) other.push(pr)
    else out[at]!.prs.push(pr)
  }

  return [...out, { name: 'Other', prs: other }].filter(g => g.prs.length)
}

/**
 * The next version after `tag` (`v1.2.3` or `1.2.3`): a major bump for a major label, minor for a
 * minor label, otherwise a patch. Undefined for a tag that isn't a semantic version, or no PRs.
 */
/** `v1.2.3` or `1.2.3` as its three numbers; undefined otherwise. */
export function semver(tag: string): number[] | undefined {
  const m = tag.match(/^v?(\d+)\.(\d+)\.(\d+)$/)

  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

export function nextVersion(tag: string | undefined, prs: readonly { labels: string[] }[], major: readonly string[], minor: readonly string[]): string | undefined {
  const m = tag?.match(/^(v?)(\d+)\.(\d+)\.(\d+)$/)
  if (!m || !prs.length) return undefined
  const has = (set: readonly string[]) => prs.some(p => p.labels.some(l => set.includes(l.toLowerCase())))
  const [x, y, z] = [Number(m[2]), Number(m[3]), Number(m[4])]

  return `${m[1]}${has(major) ? `${x + 1}.0.0` : has(minor) ? `${x}.${y + 1}.0` : `${x}.${y}.${z + 1}`}`
}

/** A dashboard tab: a name and a GitHub search (issues and PRs, any repo). */
export type Section = { name: string; query: string }

/** The tab that lists the project board rather than a search. */
export const BOARD_SECTION = 'Board'

export const DEFAULT_SECTIONS: Section[] = [
  { name: 'My PRs', query: 'is:pr is:open author:@me' },
  { name: 'Needs my review', query: 'is:pr is:open review-requested:@me' },
  { name: 'Involved', query: 'is:open involves:@me' },
  { name: 'Assigned', query: 'is:issue is:open assignee:@me' },
]

/**
 * Sections as the setting writes them: `Name=query` pairs separated by `;`, e.g.
 * `My PRs=is:pr is:open author:@me; Bugs=is:issue is:open label:bug`. Empty, the defaults;
 * a pair with no name or no query is dropped, and so is a second tab of the same name.
 */
export function parseSections(setting: string): Section[] {
  if (!setting.trim()) return DEFAULT_SECTIONS
  const out: Section[] = []
  for (const pair of setting.split(';')) {
    const at = pair.indexOf('=')
    const name = at < 0 ? '' : pair.slice(0, at).trim()
    const query = at < 0 ? '' : pair.slice(at + 1).trim()
    // Board and Releases are the dashboard's own tabs.
    if (name && query && name !== BOARD_SECTION && name !== RELEASES_SECTION && !out.some(s => s.name === name)) out.push({ name, query })
  }

  return out
}

export const DEFAULTS: Config = {
  trunks: ['main', 'master', 'develop'],
  statusField: 'Status',
  todoStatus: 'Todo',
  doneStatus: 'Done',
  extraField: '',
  worktreeGlob: '',
  holdMarkers: [],
  boardOwner: '',
  repos: [],
  sections: DEFAULT_SECTIONS,
  releaseBranch: '',
  releaseGroups: DEFAULT_RELEASE_GROUPS,
  majorLabels: ['breaking', 'breaking-change'],
  minorLabels: ['feature', 'enhancement'],
}

const list = (s: string) =>
  s
    .split(',')
    .map(m => m.trim())
    .filter(Boolean)

/** `owner/name`, as GitHub spells a repository. */
export const REPO = /^[\w.-]+\/[\w.-]+$/

function boardNumber(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.trim()) : NaN

  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** Settings from the options the engine hands `register`, defaults where unset. */
export function configFrom(options: Readonly<Record<string, unknown>> | undefined): Config {
  const str = (k: string, d: string) => {
    const v = options?.[k]

    return typeof v === 'string' ? v.trim() : d
  }
  const trunks = str('trunks', DEFAULTS.trunks.join(','))
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)

  return {
    trunks: trunks.length ? trunks : DEFAULTS.trunks,
    statusField: str('statusField', DEFAULTS.statusField) || DEFAULTS.statusField,
    todoStatus: str('todoStatus', DEFAULTS.todoStatus),
    doneStatus: str('doneStatus', DEFAULTS.doneStatus) || DEFAULTS.doneStatus,
    extraField: str('extraField', DEFAULTS.extraField),
    worktreeGlob: str('worktreeGlob', DEFAULTS.worktreeGlob),
    holdMarkers: list(str('holdMarkers', '')),
    boardOwner: str('boardOwner', ''),
    boardNumber: boardNumber(options?.boardNumber),
    repos: list(str('repos', '')).filter(r => REPO.test(r)),
    sections: parseSections(str('sections', '')),
    // A branch name, nothing more: it goes into a search, where a space would add a qualifier.
    releaseBranch: /^[\w./-]+$/.test(str('releaseBranch', '')) ? str('releaseBranch', '') : '',
    releaseGroups: parseGroups(str('releaseGroups', '')),
    majorLabels: list(str('majorLabels', 'breaking,breaking-change')).map(l => l.toLowerCase()),
    minorLabels: list(str('minorLabels', 'feature,enhancement')).map(l => l.toLowerCase()),
  }
}

/** A path glob (`*`, `?`) as a pattern that finds matching paths inside a command. */
export function globPattern(glob: string): RegExp | undefined {
  const g = glob.trim().replace(/^\.\//, '').replace(/\/+$/, '')
  if (!g) return undefined
  const body = g
    .split('')
    .map(c => (c === '*' ? '[^/\\s\'"]+' : c === '?' ? '[^/\\s\'"]' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&')))
    .join('')

  return new RegExp(`((?:[^\\s'"]*/)?${body})`, 'g')
}

/** `owner/repo#12`, `#12` (with a default repo), `12`, or an issue or PR URL. */
export function parseRef(
  text: string,
  defaultRepo?: string,
): { repo: string; number: number; isPr: boolean } | undefined {
  const s = text.trim()
  const url = s.match(/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)/)
  if (url) return { repo: url[1]!, number: Number(url[3]), isPr: url[2] === 'pull' }
  const full = s.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/)
  if (full) return { repo: full[1]!, number: Number(full[2]), isPr: false }
  const bare = s.match(/^#?(\d+)$/)
  if (bare && defaultRepo) return { repo: defaultRepo, number: Number(bare[1]), isPr: false }

  return undefined
}

/** `git@github.com:o/r.git` or `https://github.com/o/r` → `o/r`. */
export function repoFromRemote(url: string): string | undefined {
  const m = url.trim().match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/)

  return m ? `${m[1]}/${m[2]}` : undefined
}

/** The issue number a branch like `42-short-name` is for. */
export function issueFromBranch(branch: string): number | undefined {
  const m = branch.trim().match(/^(\d+)-[a-z0-9-]+$/)

  return m ? Number(m[1]) : undefined
}

/** Directories a command works in: `git -C x`, `cd x`, `pushd x`, and paths matching the worktree glob. */
export function dirsIn(text: string, worktrees?: RegExp): string[] {
  const found = new Set<string>()
  for (const m of text.matchAll(/(?:\bgit\s+-C|(?:^|[\s;&|(])(?:cd|pushd))\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    found.add(m[1]!.replace(/^["']|["']$/g, ''))
  }
  if (worktrees) for (const m of text.matchAll(worktrees)) found.add(m[1]!)

  return [...found].filter(d => d !== '-' && !d.startsWith('$'))
}

/** The markdown body split into `### Heading` (or `##`) sections. */
export function sections(body: string): Map<string, string> {
  const out = new Map<string, string>()
  let heading = ''
  let lines: string[] = []
  const flush = () => {
    if (heading) out.set(heading.toLowerCase(), lines.join('\n').trim())
  }
  for (const line of body.split(/\r?\n/)) {
    const h = line.match(/^#{2,4}\s+(.+?)\s*$/)
    if (h) {
      flush()
      heading = h[1]!
      lines = []
    } else {
      lines.push(line)
    }
  }
  flush()

  return out
}

export function hasAcceptanceCriteria(body: string): boolean {
  const ac = sections(body).get('acceptance criteria')

  return ac !== undefined && ac.replace(/`{3}\w*|_No response_/g, '').trim().length > 0
}

/** The first hold marker the title carries, matched without regard to case. */
export function holdMarker(title: string, markers: readonly string[]): string | undefined {
  const t = title.toLowerCase()

  return markers.find(m => t.includes(m.toLowerCase()))
}

/** Refs in a Dependencies section: `#12`, `owner/repo#12`, issue or PR URLs. */
export function dependencyRefs(body: string, repo: string): { repo: string; number: number }[] {
  const text = sections(body).get('dependencies') ?? ''
  const refs = new Map<string, { repo: string; number: number }>()
  const owner = repo.split('/')[0]
  for (const m of text.matchAll(/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)|(?:([\w.-]+\/)?([\w.-]+))?#(\d+)/g)) {
    // `other-repo#12` is a sibling repo of the same owner; `#12` this repo.
    const r = m[1] ?? (m[4] ? `${m[3] ? m[3].slice(0, -1) : owner}/${m[4]}` : repo)
    const n = Number(m[2] ?? m[5])
    refs.set(`${r}#${n}`, { repo: r, number: n })
  }

  return [...refs.values()].slice(0, 15)
}

const clip = (s: string, n = 140) => {
  const one = s.replace(/\s+/g, ' ').trim()

  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

/** What still needs deciding or answering, from the issue and its PR. */
export function openQuestions(snap: Snapshot, cfg: Config = DEFAULTS): string[] {
  const out: string[] = []
  const held = holdMarker(snap.title, cfg.holdMarkers)
  if (held) out.push(`Title says ${held}: settle the open decisions before planning`)
  if (!snap.isPr && !hasAcceptanceCriteria(snap.body)) out.push('No acceptance criteria yet: run plan-ticket')
  for (const [heading, text] of sections(snap.body)) {
    if (!/question|unresolved|undecided|\btbd\b|to decide/.test(heading)) continue
    for (const line of text.split('\n')) {
      const item = line.replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[ \]\s+)?/, '').trim()
      if (item && item !== '_No response_' && !/^\[x\]/i.test(item)) out.push(clip(item))
    }
  }
  for (const m of snap.body.matchAll(/^\s*[-*]\s+\[ \]\s+(.+)$/gm)) {
    const item = `To do: ${clip(m[1]!)}`
    if (!out.some(q => q.endsWith(clip(m[1]!)))) out.push(item)
  }
  for (const m of snap.body.matchAll(/^.*\b(TBD|TODO)\b.*$/gm)) {
    const line = clip(m[0].replace(/^\s*[-*]\s+/, ''))
    if (!out.some(q => q.includes(line))) out.push(line)
  }

  return out.slice(0, 20)
}

const isClosed = (state: string) => state === 'CLOSED' || state === 'MERGED'

/** The lifecycle from ticket to merge, step by step, as far as GitHub and the checkout show it. */
export function stages(snap: Snapshot, target?: Target | null, cfg: Config = DEFAULTS): Stage[] {
  const pr = snap.pr
  const hasAC = hasAcceptanceCriteria(snap.body)
  const held = holdMarker(snap.title, cfg.holdMarkers)
  const branch = pr?.head ?? target?.branch
  const reviewCurrent = !!pr && snap.reviewedSha === pr.headSha
  // A review that raised findings covers the head but hasn't passed until they're triaged.
  const reviewPassed = reviewCurrent && snap.reviewClean !== false
  const reviewStale = !!pr && !!snap.reviewedSha && !reviewCurrent
  const merged = pr?.state === 'MERGED'
  const onBoard = snap.board !== undefined
  const boardDone = !onBoard || snap.board?.status === cfg.doneStatus

  type Row = { label: string; done: boolean; warn?: string; note?: string; skip?: boolean }
  const rows: Row[] = [
    {
      label: 'Ticket ready',
      // A PR followed on its own has no ticket: its stages start at the branch.
      skip: snap.isPr,
      done: hasAC && !held,
      note: held ? `title says ${held}` : hasAC ? 'acceptance criteria present' : 'no acceptance criteria',
      warn:
        onBoard && hasAC && !!cfg.todoStatus && snap.board?.status === cfg.todoStatus && (pr || branch)
          ? `work started but the board still says ${cfg.todoStatus}`
          : undefined,
    },
    {
      label: 'Branch / worktree',
      done: !!branch || !!snap.worktree,
      note: [branch, snap.worktree ? `in ${snap.worktree}` : undefined].filter(Boolean).join(' '),
    },
    {
      label: 'Tests, build, verify',
      done: !!pr,
      warn: pr && !pr.hasTesting ? 'PR has no Testing section' : undefined,
      note: pr ? undefined : branch ? 'in progress on the branch' : undefined,
    },
    {
      label: 'Draft PR',
      done: !!pr,
      note: pr ? `#${pr.number} into ${pr.base}` : undefined,
      warn: pr && !pr.closesIssue && !snap.isPr ? `body doesn't say Closes #${snap.number}` : undefined,
    },
    {
      label: 'Independent review',
      done: reviewPassed || merged,
      warn: merged
        ? undefined
        : reviewStale
          ? 'new commits since the last review'
          : reviewCurrent && !reviewPassed
            ? 'the review raised findings: triage them, then /factory reviewed'
            : undefined,
      note: reviewCurrent ? `covers ${pr?.headSha.slice(0, 7)}` : undefined,
    },
    {
      label: 'Marked ready',
      done: !!pr && !pr.isDraft,
      warn: pr && !pr.isDraft && !reviewPassed && !merged ? 'ready without a passed review of the head' : undefined,
    },
    {
      label: 'Worktree released',
      done: snap.worktree === null && !!pr,
      skip: snap.worktree === undefined,
      note: snap.worktree ? `${snap.worktree} still holds it` : undefined,
    },
    { label: 'Merged', done: merged, note: merged ? undefined : pr?.state === 'CLOSED' ? 'PR closed unmerged' : undefined },
    {
      label: 'Follow-up',
      done: merged && (snap.isPr || isClosed(snap.state)) && boardDone,
      note: merged
        ? [!snap.isPr && !isClosed(snap.state) && 'issue still open', !boardDone && `board says ${snap.board?.status ?? 'nothing'}`]
            .filter(Boolean)
            .join(', ') || undefined
        : undefined,
    },
  ]

  let seenCurrent = false

  return rows.map(r => {
    if (r.skip) return { label: r.label, state: 'skip', note: r.note }
    if (r.done) return { label: r.label, state: r.warn ? 'warn' : 'done', note: r.warn ?? r.note }
    if (!seenCurrent) {
      seenCurrent = true

      return { label: r.label, state: 'current', note: r.warn ?? r.note }
    }

    return { label: r.label, state: r.warn ? 'warn' : 'todo', note: r.warn ?? r.note }
  })
}

/** Each condition for handing the PR over to be merged; ok null means not applicable or unknown. */
export function mergeChecks(snap: Snapshot, cfg: Config = DEFAULTS): { verdict: 'ready' | 'blocked' | 'pending' | 'none' | 'merged'; checks: Check[] } {
  const pr = snap.pr
  if (!pr) return { verdict: 'none', checks: [] }
  if (pr.state === 'MERGED') return { verdict: 'merged', checks: [] }

  const checks: Check[] = [
    { label: 'PR open', ok: pr.state === 'OPEN', note: pr.state === 'OPEN' ? undefined : pr.state.toLowerCase() },
    { label: 'Out of draft', ok: !pr.isDraft },
    {
      label: 'Independent review of the head',
      ok: snap.reviewedSha === pr.headSha && snap.reviewClean !== false,
      note: snap.reviewedSha
        ? snap.reviewedSha === pr.headSha
          ? snap.reviewClean === false
            ? 'it raised findings still to triage'
            : undefined
          : `reviewed ${snap.reviewedSha.slice(0, 7)}, head is ${pr.headSha.slice(0, 7)}`
        : 'none recorded',
    },
    {
      label: 'CI checks',
      ok: pr.checks === null ? null : pr.checks === 'SUCCESS',
      note:
        pr.checks === null
          ? 'no checks on this repo'
          : pr.failing.length
            ? `failing: ${pr.failing.join(', ')}`
            : pr.pending.length
              ? `running: ${pr.pending.join(', ')}`
              : pr.checks.toLowerCase(),
    },
    {
      label: 'No conflicts',
      ok: pr.mergeable === 'UNKNOWN' ? null : pr.mergeable === 'MERGEABLE',
      note: pr.mergeable === 'UNKNOWN' ? 'GitHub is still working it out' : pr.mergeable === 'CONFLICTING' ? 'conflicts with base' : undefined,
    },
    {
      label: 'Up to date with base',
      ok: pr.mergeState === 'BEHIND' ? false : pr.mergeState === 'UNKNOWN' ? null : true,
      note: pr.mergeState === 'BEHIND' ? `behind ${pr.base}` : undefined,
    },
    {
      // GitHub's own word on whether the branch's protection rules let it merge.
      label: 'Branch protection satisfied',
      ok: pr.mergeState === 'BLOCKED' ? false : pr.mergeState === 'UNKNOWN' ? null : true,
      note: pr.mergeState === 'BLOCKED' ? 'GitHub blocks the merge (required reviews or checks)' : undefined,
    },
    {
      label: 'Review threads resolved',
      ok: pr.unresolved.length === 0,
      note: pr.unresolved.length ? `${pr.unresolved.length} open` : undefined,
    },
    {
      label: 'Testing section in the PR',
      ok: pr.hasTesting,
    },
  ]
  if (pr.reviewDecision === 'CHANGES_REQUESTED') checks.push({ label: 'No changes requested', ok: false })
  if (pr.reviewDecision === 'REVIEW_REQUIRED') checks.push({ label: 'Required approvals', ok: false, note: 'an approving review is required' })
  if (pr.below) {
    checks.push({
      label: `Stacked on #${pr.below.number}`,
      ok: pr.below.state === 'MERGED',
      note: pr.below.state === 'MERGED' ? 'merged' : 'merge the PR below first',
    })
  } else if (!cfg.trunks.includes(pr.base)) {
    checks.push({ label: `Base is ${pr.base}`, ok: null, note: `not ${cfg.trunks.join(' or ')}` })
  }
  const openBlockers = snap.blockedBy.filter(r => !isClosed(r.state))
  if (snap.blockedBy.length) {
    checks.push({
      label: 'Not blocked by open issues',
      ok: openBlockers.length === 0,
      note: openBlockers.length ? openBlockers.map(r => `#${r.number}`).join(', ') : undefined,
    })
  }

  if (checks.some(c => c.ok === false)) return { verdict: 'blocked', checks }
  // Until GitHub has worked out whether the PR can merge, it isn't called ready.
  const undecided = pr.mergeable === 'UNKNOWN' || pr.mergeState === 'UNKNOWN'

  return { verdict: undecided ? 'pending' : 'ready', checks }
}

/** One short line for the status bar. */
export function statusLine(snap: Snapshot, target?: Target | null, cfg: Config = DEFAULTS): string {
  const st = stages(snap, target, cfg)
  const current = st.find(s => s.state === 'current')
  const merge = mergeChecks(snap, cfg)
  const tail =
    merge.verdict === 'ready'
      ? 'ready to merge'
      : merge.verdict === 'merged'
        ? 'merged'
        : current
          ? current.label.toLowerCase()
          : 'done'

  return `#${snap.number} · ${tail}`
}

/** The row a dashboard draws for one issue or lone PR: its current stage and its verdict. */
export function boardRow(snap: Snapshot, cfg: Config = DEFAULTS): BoardRow {
  const st = stages(snap, null, cfg)
  const current = st.find(x => x.state === 'current')
  const closedUnmerged = isClosed(snap.state) && snap.pr?.state !== 'MERGED' && !snap.isPr
  const stage = closedUnmerged && !snap.pr ? 'Closed' : (current?.label ?? 'Done')

  return {
    repo: snap.repo,
    number: snap.number,
    isPr: !!snap.isPr,
    title: snap.title,
    url: snap.url,
    state: snap.state,
    status: snap.board?.status,
    milestone: snap.milestone,
    stage,
    stageState: current?.state ?? 'done',
    verdict: mergeChecks(snap, cfg).verdict,
    pr: snap.isPr ? undefined : snap.pr?.number,
    branch: snap.pr?.head,
  }
}

/** The order stages are counted in, as the ticket pane lists them, then the two ends. */
export const STAGE_ORDER = [
  'Ticket ready',
  'Branch / worktree',
  'Tests, build, verify',
  'Draft PR',
  'Independent review',
  'Marked ready',
  'Worktree released',
  'Merged',
  'Follow-up',
  'Done',
  'Closed',
] as const

/** How many rows sit at each stage (in stage order, empty ones left out) and at each verdict. */
export function boardCounts(rows: readonly BoardRow[]): {
  stages: { label: string; count: number }[]
  verdicts: { ready: number; blocked: number; pending: number; merged: number; none: number }
} {
  const by = new Map<string, number>()
  for (const r of rows) by.set(r.stage, (by.get(r.stage) ?? 0) + 1)
  const order: readonly string[] = STAGE_ORDER
  const labels = [...order.filter(l => by.has(l)), ...[...by.keys()].filter(l => !order.includes(l))]
  const verdicts = { ready: 0, blocked: 0, pending: 0, merged: 0, none: 0 }
  for (const r of rows) verdicts[r.verdict]++

  return { stages: labels.map(label => ({ label, count: by.get(label) ?? 0 })), verdicts }
}

/** The milestone a team is on: the open one due soonest, else the first with no due date. */
export function currentMilestone(milestones: readonly Milestone[]): string | undefined {
  const due = milestones.filter(m => m.dueOn).sort((a, b) => (a.dueOn! < b.dueOn! ? -1 : a.dueOn! > b.dueOn! ? 1 : 0))

  return (due[0] ?? milestones[0])?.title
}

/** The day `days` before `now`, as GitHub's filters write a date. */
export function daysAgo(now: number, days: number): string {
  return new Date(now - days * 86_400_000).toISOString().slice(0, 10)
}

/** Whether GitHub's project filter can quote a milestone title: one with `"` or `\\` it can't. */
export const filterableMilestone = (title: string) => !/["\\]/.test(title)

/** Quotes a value for GitHub's project filter, so a title with spaces stays one value. */
const quote = (v: string) => `"${v}"`

/**
 * The project-filter queries that together fetch what the filter shows. The recent view needs two,
 * since the filter has no "or": open items, and items closed since the cut-off.
 */
export function boardQueries(filter: BoardFilter, now: number, milestone?: string): string[] {
  const common = [filter.repo && REPO.test(filter.repo) ? `repo:${filter.repo}` : '', filter.text.trim()].filter(Boolean).join(' ')
  const withCommon = (q: string) => [q, common].filter(Boolean).join(' ')
  if (filter.view === 'milestone') return milestone ? [withCommon(`milestone:${quote(milestone)}`)] : []
  if (filter.view === 'all') return [withCommon('')]

  return [withCommon('is:open'), withCommon(`is:closed closed:>=${daysAgo(now, RECENT_DAYS)}`)]
}

/** How far back the recent view reaches for closed items. */
export const RECENT_DAYS = 14
