/** The issue the pane follows. */
export type Target = {
  /** owner/name */
  repo: string
  number: number
  /** The feature branch, when it was found from a checkout. */
  branch?: string
  /** Set by `/factory <ref>`: activity in the session no longer moves it. */
  isPinned: boolean
  /** The number is a PR that closes no issue: the pane follows the PR itself. */
  isPr?: boolean
}

export type Ref = {
  repo: string
  number: number
  title: string
  /** OPEN, CLOSED or MERGED; UNKNOWN when it couldn't be read. */
  state: string
  isPr: boolean
}

export type Thread = { path: string; author: string; text: string }

/** One check on a PR's head: a check run (GitHub Actions or another app) or a status. */
export type Check = {
  name: string
  /** SUCCESS, FAILURE, PENDING, SKIPPED, NEUTRAL, CANCELLED, ERROR… */
  state: string
  /** How long it ran, in seconds, once it finished. */
  seconds?: number
  url?: string
  /** A GitHub Actions job's id, whose failed log can be fetched. */
  jobId?: number
}

/** A failed job's log, as the ticket shows it when expanded. */
export type JobLog = { isOpen: boolean; isLoading?: boolean; text?: string; error?: string }

export type PullRequest = {
  number: number
  title: string
  url: string
  /** OPEN, CLOSED or MERGED */
  state: string
  isDraft: boolean
  base: string
  head: string
  headSha: string
  /** MERGEABLE, CONFLICTING or UNKNOWN */
  mergeable: string
  /** CLEAN, BEHIND, BLOCKED, DIRTY, UNSTABLE, DRAFT, HAS_HOOKS or UNKNOWN */
  mergeState: string
  reviewDecision: string | null
  /** SUCCESS, PENDING, FAILURE, ERROR, EXPECTED; null with no checks. */
  checks: string | null
  failing: string[]
  pending: string[]
  /** Every check on the head, in GitHub's order. Its durations, links and job ids only where the query asked for them (the ticket's, not the dashboard rows'). */
  checkList: Check[]
  /** The repo the PR is in, when the query gave it (a PR may close an issue in another repo). */
  repo?: string
  unresolved: Thread[]
  hasTesting: boolean
  closesIssue: boolean
  /** The PR this one is stacked on, when its base is another feature branch. */
  below?: Ref
  /** Open PRs stacked on this one. */
  above: Ref[]
}

/** Facts read from GitHub and the checkout. The pane derives stages from them. */
export type Snapshot = {
  repo: string
  number: number
  title: string
  url: string
  state: string
  body: string
  labels: string[]
  assignees: string[]
  board?: { status?: string; extra?: { name: string; value: string } }
  parent?: Ref
  subIssues: Ref[]
  blockedBy: Ref[]
  blocking: Ref[]
  /** Refs named in the issue's Dependencies section. */
  mentioned: Ref[]
  pr?: PullRequest
  /** The worktree folder that holds the branch; null when none does; undefined when no worktree folders are configured or found. */
  worktree?: string | null
  /** The PR head an independent review last covered. */
  reviewedSha?: string
  /** False when that review raised findings not yet triaged (`/factory reviewed` clears it). */
  reviewClean?: boolean
  /** A PR followed on its own (it closes no issue): `number`, `title` and `body` are the PR's. */
  isPr?: boolean
  milestone?: string
  fetchedAt: number
}

export type FetchStatus = { isLoading: boolean; error?: string }

/** Which slice of the board the dashboard shows. */
export type BoardView = 'recent' | 'milestone' | 'all'

export type BoardFilter = {
  /** The dashboard tab: `Board`, or a section's name. */
  section: string
  text: string
  /** owner/name, or empty for every repo. */
  repo: string
  view: BoardView
  /** A milestone title, or empty for the current one. */
  milestone: string
}

/** One row of the dashboard: an issue (with the PR that closes it) or a PR that closes no issue. */
export type BoardRow = {
  repo: string
  number: number
  isPr: boolean
  title: string
  url: string
  /** OPEN, CLOSED or MERGED */
  state: string
  status?: string
  milestone?: string
  /** The current stage's label, or `Done` when every stage is. */
  stage: string
  stageState: 'done' | 'current' | 'warn' | 'todo' | 'skip'
  verdict: 'ready' | 'blocked' | 'pending' | 'none' | 'merged'
  /** The PR's number, for an issue row with a PR. */
  pr?: number
  /** The PR's branch, for copying. */
  branch?: string
  /** For a PR row whose issue isn't listed: the issue it closes, which pressing the row opens. */
  opens?: { repo: string; number: number }
}

export type Milestone = {
  repo: string
  title: string
  dueOn?: string
  open: number
  closed: number
}

/** A merged PR the release view lists. */
export type ReleasePr = { number: number; title: string; url: string; labels: string[] }

/** One repo's unreleased work: the PRs merged into its release branch since its latest release or tag. */
export type RepoRelease = {
  repo: string
  branch: string
  /** The latest release, or the latest tag when there are no releases; absent with neither. */
  since?: { tag: string; date: string; isRelease: boolean }
  groups: { name: string; prs: ReleasePr[] }[]
  count: number
  /** More PRs were merged than were fetched. */
  isTruncated: boolean
  /** The suggested next version, from the latest tag's semantic version. */
  next?: string
  error?: string
}

export type Board = {
  title: string
  rows: BoardRow[]
  /** The repos the repo drop-down offers. */
  repos: string[]
  /** Open milestones of those repos, soonest due first. */
  milestones: Milestone[]
  /** The milestone shown, in milestone view. */
  milestone?: string
  /** The filter these rows are for. */
  filter: BoardFilter
  /** More items matched than were fetched. */
  isTruncated: boolean
  /** The release view's repos, on the Releases tab. */
  releases?: RepoRelease[]
  /** Repos past the release view's limit, not shown. */
  releasesOmitted?: number
  fetchedAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'issue-factory': {
      target: Shaped<Target | null>
      snapshot: Shaped<Snapshot | null>
      status: FetchStatus
      board: Shaped<Board | null>
      boardFilter: Shaped<BoardFilter>
      boardStatus: FetchStatus
      /** The row the dashboard shows the ticket of, `owner/name#n`; null for the list. */
      boardDetail: Shaped<string | null>
      /** The selected row, by key, for the dashboard's keys. */
      boardSelected: Shaped<string | null>
      /** Failed jobs' logs, by `owner/name:jobId`. */
      jobLogs: Shaped<Record<string, JobLog>>
    }
  }
}
