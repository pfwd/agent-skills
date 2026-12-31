/** The issue the pane follows. */
export type Target = {
  /** owner/name */
  repo: string
  number: number
  /** The feature branch, when it was found from a checkout. */
  branch?: string
  /** Set by `/factory <ref>`: activity in the session no longer moves it. */
  isPinned: boolean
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
  fetchedAt: number
}

export type FetchStatus = { isLoading: boolean; error?: string }

declare module 'claude-code' {
  interface PluginState {
    'issue-factory': {
      target: Shaped<Target | null>
      snapshot: Shaped<Snapshot | null>
      status: FetchStatus
    }
  }
}
