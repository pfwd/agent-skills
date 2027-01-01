import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { sortRows } from './board'
import { boardCounts, boardQueries, configFrom, currentMilestone, DEFAULT_RELEASE_GROUPS, DEFAULT_SECTIONS, filterableMilestone, groupPrs, nextVersion, parseGroups, parseSections } from './model'
import type { BoardRow } from '../types'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const
const SESSION = { cwd: '/work', surface: 'desktop', isInteractive: true } as const
const pane = (requestId: string) =>
  ({
    plugin: 'issue-factory',
    component: 'Pane',
    requestId,
    props: { title: '', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
  }) as const
const BOARD = pane('issue-factory-board')
const TICKET = pane('issue-factory')
const BOARD_OPTIONS = { boardOwner: 'o', boardNumber: '3', repos: 'o/app,o/lib' }

const P = (n: number, extra: object = {}) => ({
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/o/app/pull/${n}`,
  state: 'OPEN',
  isDraft: false,
  body: '## Testing\n\nran',
  baseRefName: 'main',
  headRefName: `${n}-x`,
  headRefOid: `${n}00000aaaaaaa`,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  closingIssuesReferences: { nodes: [] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } } } }] },
  reviewThreads: { nodes: [] },
  ...extra,
})

const AC = '### Acceptance criteria\n\n```gherkin\nScenario: x\n```'
const ITEMS = [
  // An issue with a draft PR, which is also on the board and folds into the issue's row.
  { status: { name: 'In Progress' }, content: { __typename: 'Issue', number: 42, title: 'Add CSV export', url: 'u42', state: 'OPEN', body: AC, repository: { nameWithOwner: 'o/app' }, milestone: { title: 'M1' }, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [P(51, { isDraft: true })] } } },
  { status: { name: 'In Progress' }, content: { __typename: 'PullRequest', ...P(51, { isDraft: true, closingIssuesReferences: { nodes: [{ number: 42, repository: { nameWithOwner: 'o/app' } }] } }), repository: { nameWithOwner: 'o/app' }, milestone: null } },
  // An issue not started.
  { status: { name: 'Todo' }, content: { __typename: 'Issue', number: 43, title: 'Schedule exports', url: 'u43', state: 'OPEN', body: AC, repository: { nameWithOwner: 'o/app' }, milestone: null, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] } } },
  // A PR that closes no issue.
  { status: { name: 'In Progress' }, content: { __typename: 'PullRequest', ...P(60, { title: 'Bump deps' }), repository: { nameWithOwner: 'o/lib' }, milestone: null } },
  // A repo the settings leave out.
  { status: { name: 'Todo' }, content: { __typename: 'Issue', number: 7, title: 'Elsewhere', url: 'u7', state: 'OPEN', body: AC, repository: { nameWithOwner: 'o/other' }, milestone: null, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] } } },
  // A draft issue: no repository.
  { status: null, content: { __typename: 'DraftIssue' } },
]

type FakeOptions = {
  items?: unknown[]
  milestones?: { title: string; dueOn: string | null; open: { totalCount: number }; closed: { totalCount: number } }[]
  /** Makes the items query fail while on. */
  fail?: { isOn: boolean }
  /** Each GraphQL query's text, for checking what reaches GitHub. */
  sent?: string[]
  /** Holds the ticket's issue query until it resolves. */
  holdIssue?: Promise<void>
  /** Makes the ticket's issue query fail. */
  failIssue?: boolean
  /** Holds the ticket's PR query (for a PR row) until it resolves. */
  holdPr?: { gate?: Promise<void> }
  /** What each search section's query returns, and the queries asked. */
  searches?: string[]
  /** Each command run through `gh` other than GraphQL (gh browse, gh run view). */
  commands?: string[]
  /** The checks on the ticket's PR head, as GitHub's rollup lists them. */
  checks?: unknown[]
  /** Makes `gh run view` fail. */
  logFails?: boolean
  /** Each repo's latest release and tag, and the PRs merged since, for the Releases tab. */
  releases?: Record<string, { releases?: { tagName: string; createdAt: string; isDraft?: boolean; isPrerelease?: boolean }[]; release?: { tagName: string; createdAt: string }; tag?: { name: string; date: string }; prs: { number: number; title: string; mergedAt: string; labels: string[] }[]; total?: number; labelled?: number }>
  /** The release searches' queries. */
  releaseQueries?: string[]
  /** Makes the releases' repo query fail while on. */
  releasesFail?: boolean | { isOn: boolean }
  /** Holds the releases' repo query until it resolves. */
  holdReleases?: Promise<void>
  /** The repo the ticket's PR is in, when it isn't the issue's. */
  prRepo?: string
}

/** Stands in for `gh`: records each board query's filter text. */
function fakeGitHub(on: On, queries: string[], fake: FakeOptions = {}) {
  const ok = (data: unknown) => ({ value: { exitCode: 0, stdout: JSON.stringify({ data }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('session.cwd', () => ({ value: '/work' }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', async (_, e) => {
    const argv = e.argv.join(' ')
    fake.sent?.push(e.argv.find(a => a.startsWith('query=')) ?? '')
    // A checkout of #43's feature branch, for following a cd into it.
    if (argv.includes('/work/wt') && argv.includes('rev-parse')) return { value: { exitCode: 0, stdout: '43-schedule-exports\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (argv.includes('/work/wt') && argv.includes('remote get-url')) return { value: { exitCode: 0, stdout: 'git@github.com:o/app.git\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (argv.includes('rev-parse') || argv.includes('remote get-url')) {
      return { value: { exitCode: 1, stdout: '', stderr: 'not a repo', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv.includes('milestones(first: 10')) {
      const nodes = fake.milestones ?? [{ title: 'M2', dueOn: null, open: { totalCount: 1 }, closed: { totalCount: 0 } }, { title: 'M1', dueOn: '2027-01-15T00:00:00Z', open: { totalCount: 3 }, closed: { totalCount: 1 } }]

      return ok({ m0: { milestones: { nodes } }, m1: { milestones: { nodes: [] } } })
    }
    if (argv.includes('pullRequests(headRefName: $h0')) {
      // The PR below a stacked one: still open.
      return ok({ s0: { pullRequests: { nodes: [{ number: 60, title: 'Bump deps', state: 'OPEN' }] } } })
    }
    if (argv.includes('defaultBranchRef')) await fake.holdReleases
    if (argv.includes('defaultBranchRef') && (fake.releasesFail === true || (typeof fake.releasesFail === 'object' && fake.releasesFail.isOn))) {
      return { value: { exitCode: 1, stdout: '', stderr: 'HTTP 502', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv.includes('defaultBranchRef')) {
      // One aliased part per repo, its owner and name as $o<i> and $r<i>.
      const data: Record<string, unknown> = {}
      for (let i = 0; e.argv.some(a => a.startsWith(`o${i}=`)); i++) {
        const get = (k: string) => e.argv.find(a => a.startsWith(`${k}${i}=`))!.split('=').slice(1).join('=')
        const rel = fake.releases?.[`${get('o')}/${get('r')}`]
        data[`r${i}`] = {
          defaultBranchRef: { name: 'main' },
          releases: { nodes: rel?.releases ?? (rel?.release ? [rel.release] : []) },
          refs: { nodes: rel?.tag ? [{ name: rel.tag.name, target: { __typename: 'Commit', committedDate: rel.tag.date } }] : [] },
        }
      }

      return ok(data)
    }
    if (argv.includes('query: $q0')) {
      const data: Record<string, unknown> = {}
      for (let i = 0; e.argv.some(a => a.startsWith(`q${i}=`)); i++) {
        const q = e.argv.find(a => a.startsWith(`q${i}=`))!.slice(`q${i}=`.length)
        fake.releaseQueries?.push(q)
        const repo = q.match(/repo:(\S+)/)![1]!
        const rel = fake.releases?.[repo]
        const prs = rel?.prs ?? []
        // A label count's search answers how many carry the label; the list's, the total.
        data[`s${i}`] = {
          issueCount: q.includes(' label:') ? (rel?.labelled ?? 0) : (rel?.total ?? prs.length),
          nodes: prs.map(p => ({ number: p.number, title: p.title, url: `https://github.com/${repo}/pull/${p.number}`, mergedAt: p.mergedAt, labels: { nodes: p.labels.map(name => ({ name })) } })),
        }
      }

      return ok(data)
    }
    if (argv.includes('search(type: ISSUE')) {
      fake.searches?.push(e.argv.find(a => a.startsWith('q='))!.slice(2))
      // Any repo: a PR in a repo outside the board's, and an issue.
      const nodes = [
        { ...P(90, { title: 'Review me' }), __typename: 'PullRequest', repository: { nameWithOwner: 'x/elsewhere' }, milestone: null },
        { ...(ITEMS[2]!.content as object) },
      ]

      return ok({ search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } })
    }
    if (argv.startsWith('bash -c') && argv.includes('gh run view')) {
      // The job id and repo are the script's arguments, after its name.
      fake.commands?.push(`gh run view ${e.argv.slice(-2).join(' ')}`)
      if (!e.argv[2]?.includes('gh run view --job "$1" --log-failed -R "$2"')) throw new Error('the job and repo must go as arguments')
      if (fake.logFails) return { value: { exitCode: 1, stdout: '', stderr: 'failed to get run log: log not found\n', isStdoutTruncated: false, isStderrTruncated: false } }
      // --log-failed writes job, step and line, tab-separated.
      const lines = Array.from({ length: 40 }, (_, i) => `test\tRun phpunit\tline ${i + 1}`)

      return { value: { exitCode: 0, stdout: lines.join('\n'), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv.startsWith('gh browse')) {
      fake.commands?.push(argv)

      return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (argv.includes('items(first: 50')) {
      queries.push(e.argv.find(a => a.startsWith('q='))!.slice(2))
      if (fake.fail?.isOn) return { value: { exitCode: 1, stdout: '', stderr: 'HTTP 502', isStdoutTruncated: false, isStderrTruncated: false } }
      const project = { title: 'Team board', items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: fake.items ?? ITEMS } }

      return ok({ repositoryOwner: { projectV2: project } })
    }
    if (argv.includes('pullRequest(number: $n)') && argv.includes('...P')) {
      await fake.holdPr?.gate
      return ok({ repository: { pullRequest: { ...P(60, { title: 'Bump deps' }), labels: { nodes: [] }, assignees: { nodes: [] }, milestone: null } } })
    }
    if (argv.includes('issue(number: $n)')) {
      await fake.holdIssue
      if (fake.failIssue) return { value: { exitCode: 1, stdout: '', stderr: 'HTTP 401: Bad credentials', isStdoutTruncated: false, isStderrTruncated: false } }
      const base = ITEMS[0]!.content as Record<string, unknown>
      const rollup = fake.checks ? { state: 'FAILURE', contexts: { nodes: fake.checks } } : undefined
      const issue = rollup
        ? { ...base, closedByPullRequestsReferences: { nodes: [P(51, { isDraft: true, commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] }, ...(fake.prRepo ? { repository: { nameWithOwner: fake.prRepo } } : {}) })] } }
        : base

      return ok({ repository: { issue: { ...issue, labels: { nodes: [] }, assignees: { nodes: [] }, subIssues: { nodes: [] }, blocking: { nodes: [] } }, byBranch: { nodes: [] } } })
    }

    return ok({})
  })
}

const texts = async (ui: { findAll: (q: { type: 'Text' }) => Promise<{ text: string }[]> }) => (await ui.findAll({ type: 'Text' })).map(t => t.text)

test('the dashboard lists the board with a snapshot, folding PRs into their issues', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  fakeGitHub(on, queries)
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BOARD, surface })
    const all = (await texts(ui)).join('\n')
    expect(all).toContain('Team board')
    expect(all).toContain('3 items')
    // #42's draft PR is #51: one row, at the review stage; #43 not started; the lone PR #60.
    expect(all).toContain('app#42')
    expect(all).not.toContain('app#51')
    expect(all).toContain('lib#60 PR')
    expect(all).not.toContain('Elsewhere')
    expect(all).toContain('Branch / worktree 1 · Independent review 2')
    // Neither PR has a recorded review, so neither is ready.
    expect(all).toContain('PRs: 0 ready · 2 blocked · 0 waiting · 0 merged · 1 with no PR')
    await ui.unmount()
  }
  // The recent view asks for open items and items closed in the last 14 days.
  expect(queries[0]).toBe('is:open')
  expect(queries[1]).toMatch(/^is:closed closed:>=\d{4}-\d\d-\d\d$/)
})

test('the repo drop-down offers the configured repos, and filters re-query', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  fakeGitHub(on, queries)
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'desktop' })
  const repo = await ui.find({ key: 'repo' })
  expect(JSON.stringify(repo)).toContain('o/lib')
  expect(JSON.stringify(repo)).not.toContain('o/other')

  queries.length = 0
  await ui.select({ key: 'repo', value: 'o/lib' })
  expect(queries).toEqual(['is:open repo:o/lib', expect.stringMatching(/^is:closed closed:>=\S+ repo:o\/lib$/)])
  queries.length = 0
  await ui.input({ key: 'search', text: 'export' })
  expect(queries[0]).toBe('is:open repo:o/lib export')
  queries.length = 0
  await ui.select({ key: 'view', value: 'all' })
  expect(queries).toEqual(['repo:o/lib export'])
  await ui.unmount()
})

test('the milestone view starts on the milestone due soonest', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  fakeGitHub(on, queries)
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  let ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  queries.length = 0
  await ui.select({ key: 'view', value: 'milestone' })
  expect(queries).toEqual(['milestone:"M1"'])
  await ui.unmount()
  ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('due 2027-01-15')
  expect(all).toContain('1/4 closed')
  queries.length = 0
  await ui.select({ key: 'milestone', value: 'M2' })
  expect(queries).toEqual(['milestone:"M2"'])
  await ui.unmount()
})

test('pressing a row shows its ticket in the dashboard, and Back returns to the list', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  // The ticket is drawn in the dashboard itself, whatever the surface does with other tabs.
  expect((await board.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  expect(await board.find({ key: 'board-back' })).toBeTruthy()
  // The ticket pane follows the same issue.
  let ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  expect((await ticket.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  await ticket.unmount()

  await board.press({ key: 'board-back' })
  expect(await board.find({ key: 'row:o/lib#60' })).toBeTruthy()
  await board.press({ key: 'row:o/lib#60' })
  const all = (await texts(board)).join('\n')
  expect(all).toContain('#60 Bump deps')
  expect(all).toContain('PR open')
  // A PR with no issue has no ticket stage.
  expect(all).toContain('– Ticket ready')
  ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  expect((await texts(ticket)).join('\n')).toContain('#60 Bump deps')
  await ticket.unmount()
  await board.unmount()
})

test('with no board set, the dashboard says which settings to set', async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  expect((await texts(ui)).join('\n')).toContain('Set boardOwner (an organisation or user) and boardNumber')
  await ui.unmount()
})

test('board queries, counts, the current milestone and row order', () => {
  const f = { section: 'Board', text: '', repo: '', view: 'recent', milestone: '' } as const
  const now = Date.parse('2027-01-15T12:00:00Z')
  expect(boardQueries(f, now)).toEqual(['is:open', 'is:closed closed:>=2027-01-01'])
  expect(boardQueries({ ...f, view: 'milestone' }, now)).toEqual([])
  expect(boardQueries({ ...f, view: 'milestone', repo: 'o/app' }, now, 'Q1 launch')).toEqual(['milestone:"Q1 launch" repo:o/app'])
  expect(filterableMilestone('Q1 launch')).toBe(true)
  expect(filterableMilestone('v2 "beta"')).toBe(false)
  // A repo that isn't owner/name never reaches the query.
  expect(boardQueries({ ...f, view: 'all', repo: 'x y' }, now)).toEqual([''])

  expect(currentMilestone([])).toBeUndefined()
  expect(currentMilestone([{ repo: 'a', title: 'later', dueOn: '2027-03-01', open: 0, closed: 0 }, { repo: 'a', title: 'none', open: 0, closed: 0 }, { repo: 'a', title: 'soon', dueOn: '2027-02-01', open: 0, closed: 0 }])).toBe('soon')
  expect(currentMilestone([{ repo: 'a', title: 'only', open: 0, closed: 0 }])).toBe('only')

  const row = (n: number, stage: string, state = 'OPEN', verdict: BoardRow['verdict'] = 'none'): BoardRow => ({ repo: 'o/app', number: n, isPr: false, title: '', url: '', state, stage, stageState: 'current', verdict })
  const rows = [row(1, 'Ticket ready'), row(2, 'Done', 'CLOSED', 'merged'), row(3, 'Marked ready', 'OPEN', 'ready'), row(4, 'Ticket ready')]
  expect(sortRows(rows).map(r => r.number)).toEqual([3, 4, 1, 2])
  expect(boardCounts(rows)).toEqual({
    stages: [{ label: 'Ticket ready', count: 2 }, { label: 'Marked ready', count: 1 }, { label: 'Done', count: 1 }],
    verdicts: { ready: 1, blocked: 0, pending: 0, merged: 1, none: 2 },
  })
})

const issueItem = (n: number, repo: string, title: string, milestone: string | null = null) => ({
  status: { name: 'Todo' },
  content: { __typename: 'Issue', number: n, title, url: `u${n}`, state: 'OPEN', body: AC, repository: { nameWithOwner: repo }, milestone: milestone ? { title: milestone } : null, blockedBy: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] } },
})

test('a stacked PR waits for the PR below, as the ticket pane does', { options: BOARD_OPTIONS }, async ($, on) => {
  const stacked = {
    status: { name: 'In Progress' },
    content: { __typename: 'PullRequest', ...P(61, { title: 'On top', baseRefName: '60-x' }), repository: { nameWithOwner: 'o/app' }, milestone: null },
  }
  const sent: string[] = []
  fakeGitHub(on, [], { items: [stacked], sent })
  const kept = new Map<string, unknown>([['reviewed:o/app#61', { sha: '6100000aaaaaaa', isClean: true }]])
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', () => ({ value: undefined }))
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  const all = (await texts(ui)).join('\n')
  // Reviewed, green and mergeable, but the PR below is open.
  expect(all).toContain('0 ready · 1 blocked')
  // The newest PR from that branch, since a branch name can be reused.
  expect(sent.find(q => q.includes('headRefName: $h0'))).toContain('orderBy: { field: CREATED_AT, direction: DESC }')
  await ui.unmount()
})

test('a PR row whose issue is not listed opens that issue', { options: BOARD_OPTIONS }, async ($, on) => {
  const pr = {
    status: { name: 'In Progress' },
    content: { __typename: 'PullRequest', ...P(70, { closingIssuesReferences: { nodes: [{ number: 42, repository: { nameWithOwner: 'o/app' } }] } }), repository: { nameWithOwner: 'o/app' }, milestone: null },
  }
  fakeGitHub(on, [], { items: [pr] })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#70' })
  expect((await board.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  await board.unmount()
})

test('picking a repo narrows the list and the snapshot', { options: BOARD_OPTIONS }, async ($, on) => {
  // The fake answers every filter with every item: the narrowing must not rest on GitHub alone.
  fakeGitHub(on, [], { items: [issueItem(1, 'o/app', 'In app'), issueItem(2, 'o/lib', 'In lib')] })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  expect((await texts(ui)).join('\n')).toContain('2 items')
  await ui.select({ key: 'repo', value: 'o/lib' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('1 item')
  expect(all).toContain('lib#2')
  expect(all).not.toContain('app#1')
  expect(all).toContain('Branch / worktree 1')
  await ui.unmount()
})

test('a view that fails to load says it is showing the previous one', { options: BOARD_OPTIONS }, async ($, on) => {
  const fail = { isOn: false }
  fakeGitHub(on, [], { fail })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  fail.isOn = true
  await ui.select({ key: 'view', value: 'all' })
  const shown = (await texts(ui)).join('\n')
  expect(shown).toContain("Couldn't load this view (HTTP 502): showing the previous one.")
  // The age of the previous view still drawn.
  expect(shown).toContain('updated just now')
  await ui.unmount()
})

test('a milestone title with quotes is matched here, not by the project filter', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  fakeGitHub(on, queries, {
    items: [issueItem(1, 'o/app', 'In beta', 'v2 "beta"'), issueItem(2, 'o/app', 'Elsewhere', 'v3')],
    milestones: [{ title: 'v2 "beta"', dueOn: '2027-02-01T00:00:00Z', open: { totalCount: 1 }, closed: { totalCount: 0 } }],
  })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  queries.length = 0
  await ui.select({ key: 'view', value: 'milestone' })
  expect(queries).toEqual([''])
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('app#1')
  expect(all).not.toContain('app#2')
  await ui.unmount()
})

test('repo names reach GitHub as variables, never in the query text', { options: BOARD_OPTIONS }, async ($, on) => {
  const sent: string[] = []
  fakeGitHub(on, [], { sent })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.select({ key: 'view', value: 'milestone' })
  await ui.unmount()
  const milestoneQuery = sent.find(q => q.includes('milestones(first: 10'))!
  expect(milestoneQuery).toContain('repository(owner: $o0, name: $r0)')
  expect(sent.some(q => q.includes('o/app') || q.includes('"lib"'))).toBe(false)
})

test('a dashboard drawn after a reload polls again without /factory board', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  fakeGitHub(on, queries)
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  // No /factory board in this copy: the pane is drawn as a placed pane is after a reload.
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await clock.settle()
  expect(queries.length).toBeGreaterThan(0)
  queries.length = 0
  await clock.advance(300_000)
  expect(queries.length).toBeGreaterThan(0)
  await ui.unmount()
})

test('the ticket pane sends names as variables and asks for the newest PR below', { options: BOARD_OPTIONS }, async ($, on) => {
  const sent: string[] = []
  fakeGitHub(on, [], { sent })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  await board.unmount()
  const stack = sent.find(q => q.includes('stack: repository'))!
  expect(stack).toContain('repository(owner: $so, name: $sr)')
  expect(stack).toContain('baseRefName: $head')
  expect(stack).not.toContain('"o"')
})

test('the dashboard leaves a ticket when the ticket moves elsewhere, or on /factory board', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  expect(await board.find({ key: 'board-back' })).toBeTruthy()
  // Following another issue elsewhere: the dashboard goes back to the list, not to #43's ticket.
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#43' })
  expect(await board.find({ key: 'board-back' })).toBeUndefined()
  expect(await board.find({ key: 'row:o/app#42' })).toBeTruthy()

  await board.press({ key: 'row:o/app#42' })
  expect(await board.find({ key: 'board-back' })).toBeTruthy()
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  expect(await board.find({ key: 'board-back' })).toBeUndefined()
  await board.unmount()
})

test('the ticket view says loading until the pressed row is drawn, and the board keeps polling', { options: BOARD_OPTIONS }, async ($, on) => {
  const queries: string[] = []
  // The issue query is held, so the ticket stays unloaded while the test looks.
  let release = () => {}
  const holdIssue = new Promise<void>(r => (release = r))
  fakeGitHub(on, queries, { holdIssue })
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  const pressing = board.press({ key: 'row:o/app#42' })
  await clock.settle()
  const loading = (await texts(board)).join('\n')
  expect(loading).toContain('o/app#42')
  expect(loading).toContain('Loading from GitHub')
  release()
  await pressing
  expect((await board.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')

  // Five minutes on, the board is still polled though the ticket view shows.
  queries.length = 0
  await clock.advance(300_000)
  expect(queries.length).toBeGreaterThan(0)
  await board.unmount()
})

test('a cd into another feature branch takes the dashboard back to the list', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  const clock = mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  expect(await board.find({ key: 'board-back' })).toBeTruthy()
  await $.command.run({ ...RUN, command: 'factory', args: 'auto' })
  await $.tool.call({ tool: 'Bash', command: 'cd /work/wt && make test' })
  await clock.settle()
  expect(await board.find({ key: 'board-back' })).toBeUndefined()
  await board.unmount()
})

test('a ticket that fails to load shows the error and Retry in the dashboard', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [], { failIssue: true })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  expect((await texts(board)).join('\n')).toContain("Couldn't load: HTTP 401: Bad credentials")
  expect(await board.find({ key: 'retry' })).toBeTruthy()
  expect(await board.find({ key: 'board-back' })).toBeTruthy()
  await board.unmount()
})

test('another ticket never shows under a pressed row while its own loads', { options: BOARD_OPTIONS }, async ($, on) => {
  const holdPr: NonNullable<FakeOptions['holdPr']> = {}
  fakeGitHub(on, [], { holdPr })
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  expect((await texts(board)).join('\n')).toContain('Add CSV export')
  await board.press({ key: 'board-back' })

  let release = () => {}
  holdPr.gate = new Promise<void>(r => (release = r))
  const pressing = board.press({ key: 'row:o/lib#60' })
  await clock.settle()
  const meanwhile = (await texts(board)).join('\n')
  expect(meanwhile).not.toContain('Add CSV export')
  expect(meanwhile).toContain('o/lib#60')
  release()
  await pressing
  expect((await texts(board)).join('\n')).toContain('#60 Bump deps')
  await board.unmount()
})

test('a row pressed as a refresh of another issue ends still gets its own ticket', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  const clock = mock.clock(on)
  // Holds the last write of a ticket refresh, after its final check: the window a press can join.
  let release = () => {}
  const hold = { isOn: false, isStarted: false, gate: new Promise<void>(r => (release = r)) }
  on('state.set', async (_, e, next) => {
    const value = e.value as { isLoading?: boolean } | undefined
    if (hold.isOn && e.key === 'status' && value?.isLoading === false) {
      hold.isOn = false
      hold.isStarted = true
      await hold.gate
    }

    return next(e)
  })
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const board = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await board.press({ key: 'row:o/app#42' })
  await board.press({ key: 'board-back' })

  hold.isOn = true
  const refreshing = $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
  for (let i = 0; i < 50 && !hold.isStarted; i++) await clock.settle()
  expect(hold.isStarted).toBe(true)
  const pressing = board.press({ key: 'row:o/lib#60' })
  await clock.settle()
  release()
  await Promise.all([refreshing, pressing])
  await clock.settle()
  expect((await texts(board)).join('\n')).toContain('#60 Bump deps')
  await board.unmount()
})

test('a refresh that fails after the ticket moved on fetches the issue now followed', { options: BOARD_OPTIONS }, async ($, on) => {
  let release = () => {}
  const holdIssue = new Promise<void>(r => (release = r))
  fakeGitHub(on, [], { holdIssue, failIssue: true })
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  // #42's fetch is held, then fails; meanwhile the ticket moves to the lone PR #60.
  const following = $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await clock.settle()
  const moving = $.command.run({ ...RUN, command: 'factory', args: 'https://github.com/o/lib/pull/60' })
  await clock.settle()
  release()
  await Promise.all([following, moving])
  await clock.settle()
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  const all = (await texts(ticket)).join('\n')
  expect(all).toContain('#60 Bump deps')
  expect(all).not.toContain("Couldn't load")
  await ticket.unmount()
})

const WIDE = { ...BOARD, props: { ...BOARD.props, bodyColumns: 160 } }

test('sections: tabs of saved searches across any repo, beside the board', { options: BOARD_OPTIONS }, async ($, on) => {
  const searches: string[] = []
  fakeGitHub(on, [], { searches })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  // The board first, then the default sections, numbered for their keys.
  expect((await ui.find({ key: 'tab:Board' }))).toBeTruthy()
  expect(JSON.stringify(await ui.find({ key: 'tab:Needs my review' }))).toContain('"hotkey":"3"')
  await ui.press({ key: 'tab:Needs my review' })
  // The repos setting narrows the search on GitHub's side too.
  expect(searches).toEqual(['is:pr is:open review-requested:@me repo:o/app repo:o/lib'])
  const all = (await texts(ui)).join('\n')
  // A search reaches past the board's repos, so the `repos` setting narrows it: x/elsewhere is out.
  expect(all).toContain('app#43')
  expect(all).not.toContain('elsewhere#90')
  // Board-only controls go.
  expect(await ui.find({ key: 'view' })).toBeUndefined()
  searches.length = 0
  await ui.input({ key: 'search', text: 'export' })
  expect(searches).toEqual(['is:pr is:open review-requested:@me repo:o/app repo:o/lib export'])
  await ui.unmount()
})

test('with no repos set, a section lists any repo, and no board means no Board tab', async ($, on) => {
  fakeGitHub(on, [], { searches: [] })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  expect(await ui.find({ key: 'tab:Board' })).toBeUndefined()
  expect(await ui.find({ key: 'tab:My PRs' })).toBeTruthy()
  expect((await texts(ui)).join('\n')).toContain('elsewhere#90 PR')
  await ui.unmount()
})

test('split view: at 120 columns and wider the list stays beside the ticket', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...WIDE, surface: 'terminal' })
  expect((await texts(ui)).join('\n')).toContain('Select a row')
  await ui.press({ key: 'row:o/app#42' })
  expect(await ui.find({ key: 'row:o/app#43' })).toBeTruthy()
  expect(await ui.find({ key: 'board-back' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  await ui.unmount()
})

for (const [layout, view] of [['narrow', BOARD], ['wide', WIDE]] as const) {
  test(`keys, ${layout}: j twice leaves the ticket closed, Enter opens the third row, o opens it in the browser`, { options: BOARD_OPTIONS }, async ($, on) => {
    const commands: string[] = []
    fakeGitHub(on, [], { commands })
    mock.store(on)
    mock.clock(on)
    await $.session.start(SESSION)
    await $.command.run({ ...RUN, command: 'factory', args: 'board' })
    const ui = await $.ui.mount({ ...view, surface: 'terminal' })
    const order = (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(k => k?.startsWith('row:'))
    expect(order.length).toBe(3)
    expect(JSON.stringify(await ui.find({ key: 'key-down' }))).toContain('"hotkey":"j"')
    await ui.press({ key: 'key-down' })
    await ui.press({ key: 'key-down' })
    const third = (await ui.findAll({ type: 'Button' })).find(b => b.key === order[2])
    expect(third?.text.startsWith('▸')).toBe(true)
    // Moving only selects: no ticket opens, and nothing is followed.
    expect(await ui.find({ type: 'Text', text: /^#\d+ / })).toBeUndefined()
    const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
    expect((await texts(ticket)).join('\n')).toContain('No issue yet')
    await ticket.unmount()
    // Enter presses the row holding the focus ring, which j moved to the marked row. (A mounted
    // drawing doesn't report the ring, so the test presses the marked row itself.)
    await ui.press({ key: order[2]! })
    // The fake answers every ticket with #42's data, so the number says which row opened.
    expect((await ui.find({ type: 'Text', text: /^#43 / }))).toBeTruthy()
    // Narrow, the ticket replaces the list and carries o itself; wide, the list's o acts on the row.
    await ui.press({ key: view === BOARD ? 'qa-open' : 'key-open' })
    expect(commands).toEqual(['gh browse 43 -R o/app'])
    if (view === BOARD) expect(JSON.stringify(await ui.find({ key: 'qa-open' }))).toContain('"hotkey":"o"')
    await ui.unmount()
  })
}

test('a first load shows the view it loaded, with no stale banner', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [])
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  expect((await texts(ui)).join('\n')).not.toContain('showing the previous one')
  await ui.unmount()
})

test('switching tabs starts the selection again at the first row', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [], { searches: [] })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'key-down' })
  await ui.press({ key: 'tab:My PRs' })
  const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row:'))
  expect(rows[0]?.text.startsWith('▸')).toBe(true)
  await ui.unmount()
})

test('quick actions: open in the browser, copy the branch and the URL, nothing written', { options: BOARD_OPTIONS }, async ($, on) => {
  const commands: string[] = []
  const sent: string[] = []
  fakeGitHub(on, [], { commands, sent })
  mock.store(on)
  mock.clock(on)
  const copied: string[] = []
  on('ui.copy', (_, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  // The first row is selected: app#42, whose PR #51 has the branch 51-x.
  await ui.press({ key: 'key-open' })
  await ui.press({ key: 'key-branch' })
  await ui.press({ key: 'key-url' })
  expect(commands).toEqual(['gh browse 42 -R o/app'])
  // The row's own address, as GitHub gave it (the fake's is short).
  expect(copied).toEqual(['51-x', 'u42'])
  // Read-only: no GraphQL mutation was sent.
  expect(sent.some(q => /\bmutation\b/.test(q))).toBe(false)
  await ui.unmount()

  // The ticket pane's own quick actions carry the keys; the dashboard's copy of the ticket doesn't.
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  expect(JSON.stringify(await ticket.find({ key: 'qa-open' }))).toContain('"hotkey":"o"')
  await ticket.unmount()
})

test('sections parse from the setting', () => {
  expect(parseSections('')).toEqual(DEFAULT_SECTIONS)
  expect(parseSections(' Bugs = is:issue label:bug ; Mine=author:@me;bad; =x; Board=is:open; Bugs=again')).toEqual([
    { name: 'Bugs', query: 'is:issue label:bug' },
    { name: 'Mine', query: 'author:@me' },
  ])
})

const CHECKS = [
  { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:00:42Z', detailsUrl: 'https://ci.example/lint', databaseId: 700, checkSuite: { app: { slug: 'github-actions' } } },
  { __typename: 'CheckRun', name: 'phpunit', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2027-01-01T10:00:00Z', completedAt: '2027-01-01T10:02:05Z', detailsUrl: 'https://ci.example/phpunit', databaseId: 777, checkSuite: { app: { slug: 'github-actions' } } },
  { __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: null, startedAt: '2027-01-01T10:00:00Z', completedAt: null, detailsUrl: 'https://ci.example/e2e', databaseId: 778, checkSuite: { app: { slug: 'github-actions' } } },
  { __typename: 'StatusContext', context: 'external/deploy', state: 'FAILURE', targetUrl: 'https://deploy.example/1' },
]

test('CI detail: every check with its state, duration and run, and a failed job\'s log on demand', async ($, on) => {
  const commands: string[] = []
  fakeGitHub(on, [], { checks: CHECKS, commands })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  const all = (await texts(ticket)).join('\n')
  expect(all).toContain('CI (4)')
  expect(all).toContain('✓ lint success · 42s')
  expect(all).toContain('✗ phpunit failure · 2m 5s')
  expect(all).toContain('● e2e pending')
  expect(all).toContain('✗ external/deploy failure')
  expect((await ticket.findAll({ type: 'Link' })).map(l => l.props.href)).toContain('https://ci.example/phpunit')
  // A log only for a failed Actions job: not for the passing one, the running one, or another CI's status.
  expect(await ticket.find({ key: 'ci-log:777' })).toBeTruthy()
  expect(await ticket.find({ key: 'ci-log:700' })).toBeUndefined()
  expect(await ticket.find({ key: 'ci-log:778' })).toBeUndefined()
  expect((await ticket.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('ci-log:'))).toHaveLength(1)

  await ticket.press({ key: 'ci-log:777' })
  expect(commands).toEqual(['gh run view 777 o/app'])
  const shown = (await texts(ticket)).join('\n')
  // The last 30 lines, without the job and step columns.
  expect(shown).toContain('line 40')
  expect(shown).toContain('line 11')
  expect(shown).not.toContain('line 10\n')
  expect(shown).not.toContain('Run phpunit')
  // Hidden and shown again: the log kept for that job isn't fetched a second time.
  await ticket.press({ key: 'ci-log:777' })
  expect((await texts(ticket)).join('\n')).not.toContain('line 40')
  await ticket.press({ key: 'ci-log:777' })
  expect((await texts(ticket)).join('\n')).toContain('line 40')
  expect(commands).toHaveLength(1)
  await ticket.unmount()
})

test('CI detail: a log that can\'t be fetched says why', async ($, on) => {
  fakeGitHub(on, [], { checks: CHECKS, logFails: true })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  await ticket.press({ key: 'ci-log:777' })
  expect((await texts(ticket)).join('\n')).toContain("Couldn't fetch the log: failed to get run log: log not found")
  await ticket.unmount()
})

test('CI detail: a cancelled job has no log to show', async ($, on) => {
  const cancelled = { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: null, completedAt: null, detailsUrl: 'https://ci.example/deploy', databaseId: 900, checkSuite: { app: { slug: 'github-actions' } } }
  fakeGitHub(on, [], { checks: [cancelled] })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  expect((await texts(ticket)).join('\n')).toContain('✗ deploy cancelled')
  expect(await ticket.find({ key: 'ci-log:900' })).toBeUndefined()
  await ticket.unmount()
})

const RELEASES = {
  'o/app': {
    release: { tagName: 'v1.2.0', createdAt: '2026-12-01T12:00:00Z' },
    prs: [
      { number: 60, title: 'Add CSV export', mergedAt: '2026-12-05T10:00:00Z', labels: ['enhancement'] },
      { number: 61, title: 'Fix the export date', mergedAt: '2026-12-06T10:00:00Z', labels: ['bug'] },
      { number: 62, title: 'Tidy the README', mergedAt: '2026-12-07T10:00:00Z', labels: [] },
      // Merged the same day as the release, but before it: already released.
      { number: 59, title: 'Before the release', mergedAt: '2026-12-01T09:00:00Z', labels: ['bug'] },
    ],
  },
  'o/lib': { tag: { name: '2.4.1', date: '2026-11-20T08:00:00Z' }, prs: [{ number: 8, title: 'Drop the old API', mergedAt: '2026-11-25T10:00:00Z', labels: ['breaking'] }] },
}

test('releases: per repo, the PRs merged since the latest release or tag, grouped, with the next version', { options: BOARD_OPTIONS }, async ($, on) => {
  const releaseQueries: string[] = []
  fakeGitHub(on, [], { releases: RELEASES, releaseQueries })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  // The last tab, after the board and the sections.
  expect(JSON.stringify(await ui.find({ key: 'tab:Releases' }))).toContain('"hotkey":"6"')
  await ui.press({ key: 'tab:Releases' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('→ main · since v1.2.0 (2026-12-01) · 3 PRs')
  expect(all).toContain(' · next v1.3.0')
  expect(all).toContain('Features (1)')
  expect(all).toContain('Fixes (1)')
  expect(all).toContain('Other (1)')
  // A repo with a tag and no release compares against the tag; a breaking label is a major bump.
  expect(all).toContain('since 2.4.1 (2026-11-20, a tag) · 1 PR')
  expect(all).toContain(' · next 3.0.0')
  const links = (await ui.findAll({ type: 'Link' })).map(l => String(l.props.label))
  expect(links.some(l => l.includes('#60 Add CSV export'))).toBe(true)
  expect(links.some(l => l.includes('#59'))).toBe(false)
  // From the release's own time, so a PR merged before it that day isn't counted.
  expect(releaseQueries.filter(q => !q.includes(' label:'))).toEqual(['repo:o/app is:pr is:merged base:main merged:>2026-12-01T12:00:00Z', 'repo:o/lib is:pr is:merged base:main merged:>2026-11-20T08:00:00Z'])
  expect(releaseQueries).toContain('repo:o/app is:pr is:merged base:main merged:>2026-12-01T12:00:00Z label:"breaking","breaking-change"')
  // The board's rows and row keys aren't drawn on the Releases tab.
  expect((await ui.findAll({ type: 'Button' })).some(b => b.key?.startsWith('row:'))).toBe(false)
  expect(await ui.find({ key: 'key-down' })).toBeUndefined()
  expect(all).toContain('Releases · 2 repos')
  // The board's own controls and keys aren't drawn for releases.
  expect(await ui.find({ key: 'search' })).toBeUndefined()
  expect(await ui.find({ key: 'view' })).toBeUndefined()
  await ui.unmount()
})

test('releases: a repo with no release or tag, and the branch setting', { options: { ...BOARD_OPTIONS, releaseBranch: 'develop' } }, async ($, on) => {
  const releaseQueries: string[] = []
  fakeGitHub(on, [], { releases: { 'o/app': { prs: [{ number: 1, title: 'First', mergedAt: '2026-10-01T10:00:00Z', labels: [] }] } }, releaseQueries })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:Releases' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('o/app')
  expect(all).toContain('→ develop · no release or tag yet · 1 PR')
  expect(all).not.toContain('next')
  expect(releaseQueries[0]).toBe('repo:o/app is:pr is:merged base:develop')
  await ui.unmount()
})

test('release groups and next versions', () => {
  expect(parseGroups('')).toEqual(DEFAULT_RELEASE_GROUPS)
  expect(parseGroups('New=Feature, enhancement; Bugs=bug; Empty=; =x; New=again')).toEqual([
    { name: 'New', labels: ['feature', 'enhancement'] },
    { name: 'Bugs', labels: ['bug'] },
  ])
  const prs = [{ labels: ['Bug', 'enhancement'] }, { labels: [] }]
  // A PR goes in the first group it matches.
  expect(groupPrs(prs, DEFAULT_RELEASE_GROUPS).map(g => [g.name, g.prs.length])).toEqual([['Features', 1], ['Other', 1]])
  const major = ['breaking']
  const minor = ['feature', 'enhancement']
  expect(nextVersion('v1.2.3', [{ labels: ['bug'] }], major, minor)).toBe('v1.2.4')
  expect(nextVersion('1.2.3', [{ labels: ['Enhancement'] }], major, minor)).toBe('1.3.0')
  expect(nextVersion('v1.2.3', [{ labels: ['breaking'] }, { labels: ['feature'] }], major, minor)).toBe('v2.0.0')
  expect(nextVersion('release-7', [{ labels: [] }], major, minor)).toBeUndefined()
  expect(nextVersion('v1.0.0', [], major, minor)).toBeUndefined()
  expect(nextVersion(undefined, [{ labels: [] }], major, minor)).toBeUndefined()
})

test('CI detail: a PR in another repo has its logs fetched from that repo', async ($, on) => {
  const commands: string[] = []
  fakeGitHub(on, [], { checks: CHECKS, commands, prRepo: 'o/api' })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ticket = await $.ui.mount({ ...TICKET, surface: 'terminal' })
  await ticket.press({ key: 'ci-log:777' })
  expect(commands).toEqual(['gh run view 777 o/api'])
  await ticket.unmount()
})

test('the dashboard rows\' queries leave out the per-check detail the ticket asks for', { options: BOARD_OPTIONS }, async ($, on) => {
  const sent: string[] = []
  fakeGitHub(on, [], { sent })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const items = sent.find(q => q.includes('items(first: 50'))!
  expect(items).not.toContain('databaseId')
  expect(items).not.toContain('startedAt')
  // The search sections' rows too.
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:My PRs' })
  await ui.unmount()
  const search = sent.find(q => q.includes('search(type: ISSUE'))!
  expect(search).not.toContain('databaseId')
  expect(search).not.toContain('startedAt')
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  expect(sent.find(q => q.includes('issue(number: $n)'))).toContain('databaseId')
})

test('releases: drafts and prereleases are skipped, and the highest version counts, not the newest', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [], {
    releases: {
      'o/app': {
        releases: [
          { tagName: 'v1.4.0', createdAt: '2026-12-20T00:00:00Z', isDraft: true },
          { tagName: 'v1.3.0-rc.1', createdAt: '2026-12-15T00:00:00Z', isPrerelease: true },
          // A prerelease with a plain version number: left out for being a prerelease.
          { tagName: 'v1.3.0', createdAt: '2026-12-14T00:00:00Z', isPrerelease: true },
          // A backport, released after v1.2.0 but below it.
          { tagName: 'v1.1.5', createdAt: '2026-12-10T00:00:00Z' },
          { tagName: 'v1.2.0', createdAt: '2026-12-01T12:00:00Z' },
        ],
        prs: [{ number: 60, title: 'A fix', mergedAt: '2026-12-05T10:00:00Z', labels: ['bug'] }],
      },
    },
  })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:Releases' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('since v1.2.0 (2026-12-01)')
  expect(all).toContain(' · next v1.2.1')
  await ui.unmount()
})

test('releases: past the PRs listed, the label counts still set the bump', { options: BOARD_OPTIONS }, async ($, on) => {
  // 80 merged since, of which some are breaking: only 1 is listed here, and it's a fix.
  fakeGitHub(on, [], {
    releases: { 'o/app': { release: { tagName: 'v2.0.0', createdAt: '2026-12-01T00:00:00Z' }, prs: [{ number: 9, title: 'A fix', mergedAt: '2026-12-02T00:00:00Z', labels: ['bug'] }], total: 80, labelled: 3 } },
  })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:Releases' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain('1+ PR')
  expect(all).toContain(' · next v3.0.0')
  await ui.unmount()
})

test('release settings: a section can\'t take the Releases name, and a branch with spaces is ignored', () => {
  expect(parseSections('Releases=is:pr; Mine=author:@me')).toEqual([{ name: 'Mine', query: 'author:@me' }])
  expect(configFrom({ releaseBranch: 'release/1.x' }).releaseBranch).toBe('release/1.x')
  expect(configFrom({ releaseBranch: 'main repo:other/x' }).releaseBranch).toBe('')
})

test('releases: a Releases tab that fails to load shows none of the board\'s summaries', { options: BOARD_OPTIONS }, async ($, on) => {
  fakeGitHub(on, [], { releasesFail: true })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  expect((await texts(ui)).join('\n')).toContain('PRs: ')
  await ui.press({ key: 'tab:Releases' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain("Couldn't load the releases (HTTP 502).")
  expect(all).not.toContain('showing the previous one')
  expect(all).not.toContain('0 repos')
  expect(all).not.toContain('updated just now')
  expect(all).not.toContain('PRs: ')
  expect(all).not.toContain('Independent review 2')
  expect(all).not.toContain('Team board')
  expect(all).toContain('Releases')
  await ui.unmount()
})

test('releases: repos past the limit are said to be left out', { options: { ...BOARD_OPTIONS, repos: Array.from({ length: 23 }, (_, i) => `o/r${i}`).join(',') } }, async ($, on) => {
  fakeGitHub(on, [], { releases: {} })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:Releases' })
  expect((await texts(ui)).join('\n')).toContain('…and 3 more repos')
  await ui.unmount()
})

test('releases: while it loads over a list tab it says so, and titles use the full width', { options: BOARD_OPTIONS }, async ($, on) => {
  let release = () => {}
  const holdReleases = new Promise<void>(r => (release = r))
  const long = 'A'.repeat(110)
  fakeGitHub(on, [], { holdReleases, releases: { 'o/app': { release: { tagName: 'v1.0.0', createdAt: '2026-12-01T00:00:00Z' }, prs: [{ number: 5, title: long, mergedAt: '2026-12-02T00:00:00Z', labels: [] }] } } })
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...WIDE, surface: 'terminal' })
  const pressing = ui.press({ key: 'tab:Releases' })
  await clock.settle()
  const loading = (await texts(ui)).join('\n')
  expect(loading).toContain('Loading the releases…')
  expect(loading).not.toContain('showing the previous one')
  // No age either: nothing of the list tab's board is drawn here.
  expect(loading).not.toContain('updated ')
  release()
  await pressing
  // 160 columns, no ticket side: a title is cut near the full width, not half of it.
  const label = (await ui.findAll({ type: 'Link' })).map(l => String(l.props.label)).find(l => l.includes('#5 '))!
  expect(label.length).toBeGreaterThan(100)
  await ui.unmount()
})

test('releases: another repo picked that fails to load keeps the previous list, marked as such', { options: BOARD_OPTIONS }, async ($, on) => {
  const releasesFail = { isOn: false }
  fakeGitHub(on, [], { releasesFail, releases: RELEASES })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'board' })
  const ui = await $.ui.mount({ ...BOARD, surface: 'terminal' })
  await ui.press({ key: 'tab:Releases' })
  releasesFail.isOn = true
  await ui.select({ key: 'repo', value: 'o/app' })
  const all = (await texts(ui)).join('\n')
  expect(all).toContain("Couldn't load this view (HTTP 502): showing the previous one.")
  expect(all).toContain('· 2 repos')
  // The previous list's own age, as on the other tabs.
  expect(all).toContain('updated just now')
  await ui.unmount()
})
