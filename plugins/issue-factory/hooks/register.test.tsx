import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { configFrom, dependencyRefs, dirsIn, globPattern, mergeChecks, openQuestions, parseRef, stages } from './model'
import { reportIsClean } from './register'
import type { Snapshot } from '../types'

const RUN = { origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as const

const PANE = {
  plugin: 'issue-factory',
  component: 'Pane',
  requestId: 'issue-factory',
  props: {
    title: 'Issue factory',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const BODY = `### Summary

Export reports as CSV.

### Acceptance criteria

\`\`\`gherkin
Scenario: saving
\`\`\`

### Open questions

- Should the export include archived rows?

### Dependencies

Needs #40 and other-repo#9.
`

const PR = {
  number: 51,
  title: '#42 Add CSV export',
  url: 'https://github.com/o/app/pull/51',
  state: 'OPEN',
  isDraft: false,
  body: 'Closes #42\n\n## Testing\n\nall green',
  baseRefName: 'develop',
  headRefName: '42-csv-export',
  headRefOid: 'abcdef1234567890' as string,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  reviewDecision: null,
  closingIssuesReferences: { nodes: [{ number: 42, repository: { nameWithOwner: 'o/app' } }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'phpstan', status: 'COMPLETED', conclusion: 'FAILURE' }] } } } }] },
  reviewThreads: { nodes: [{ isResolved: false, path: 'src/Export.ts', comments: { nodes: [{ body: 'Why not a command?', author: { login: 'rev' } }] } }] },
}

const ISSUE = {
  data: {
    repository: {
      issue: {
        title: 'Add CSV export',
        url: 'https://github.com/o/app/issues/42',
        state: 'OPEN',
        body: BODY,
        labels: { nodes: [{ name: 'enhancement' }] },
        assignees: { nodes: [] },
        parent: { number: 10, title: 'Milestone 1', state: 'OPEN', repository: { nameWithOwner: 'o/app' } },
        subIssues: { nodes: [] },
        blockedBy: { nodes: [{ number: 40, title: 'Report table', state: 'OPEN', repository: { nameWithOwner: 'o/app' } }] },
        blocking: { nodes: [{ number: 44, title: 'Schedule exports', state: 'OPEN', repository: { nameWithOwner: 'o/app' } }] },
        projectItems: { nodes: [{ project: { title: 'Team board' }, status: { name: 'In Progress' }, extra: { name: 'Iteration 2' } }] },
        closedByPullRequestsReferences: { nodes: [PR] },
      },
      byBranch: { nodes: [] },
    },
  },
}

type HostOptions = {
  /** The token lacks the project scope: a query asking for the board fails. */
  noProjectScope?: boolean
  /** Holds the fetch of this issue number until the test's clock moves on. */
  slowIssue?: { number: number; sleep: (ms: number) => Promise<void>; isStarted?: boolean }
  /** While on, the issue has no PR. */
  noPr?: { isOn: boolean }
}

/** Stands in for `gh` and `git` on the host. */
function fakeHost(on: On, host: HostOptions = {}) {
  on('session.cwd', () => ({ value: '/work' }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', async (_, e) => {
    const argv = e.argv.join(' ')
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv.startsWith('bash -c')) return ok('worktrees/w2\t42-csv-export\n')
    if (argv.includes('rev-parse --abbrev-ref')) return ok(argv.includes('/work/wt') ? '42-csv-export\n' : 'develop\n')
    if (argv.includes('remote get-url')) return ok('git@github.com:o/app.git\n')
    if (argv.includes('issue(number')) {
      const n = Number(argv.match(/ n=(\d+)/)?.[1])
      if (host.slowIssue?.number === n) {
        host.slowIssue.isStarted = true
        await host.slowIssue.sleep(1_000)
      }
      if (host.noProjectScope && argv.includes('projectItems')) {
        return ok(JSON.stringify({ data: null, errors: [{ message: 'Your token has not been granted the required scopes' }] }))
      }
      // Answer only what the query asks for, as GitHub does.
      const { projectItems, ...rest } = ISSUE.data.repository.issue
      const items = { nodes: projectItems.nodes.map(({ extra, ...item }) => (argv.includes('extra:') ? { ...item, extra } : item)) }
      const issue = {
        ...rest,
        ...(argv.includes('projectItems') ? { projectItems: items } : {}),
        ...(host.noPr?.isOn ? { closedByPullRequestsReferences: { nodes: [] } } : {}),
        title: n === 42 ? 'Add CSV export' : `Issue ${n}`,
      }

      return ok(JSON.stringify({ data: { repository: { ...ISSUE.data.repository, issue } } }))
    }
    if (argv.startsWith('gh api graphql')) {
      return ok(JSON.stringify({ data: { d0: { issueOrPullRequest: { __typename: 'Issue', number: 40, title: 'Report table', state: 'OPEN' } }, stack: { above: { nodes: [] } } } }))
    }

    return { value: { exitCode: 1, stdout: '', stderr: 'unexpected', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

const SESSION = { cwd: '/work', surface: 'desktop', isInteractive: true } as const

test('refs, dependencies and questions are read from the issue', () => {
  expect(parseRef('https://github.com/o/app/pull/51')).toEqual({ repo: 'o/app', number: 51, isPr: true })
  expect(parseRef('#42', 'o/app')).toEqual({ repo: 'o/app', number: 42, isPr: false })
  expect(dependencyRefs(BODY, 'o/app')).toEqual([
    { repo: 'o/app', number: 40 },
    { repo: 'o/other-repo', number: 9 },
  ])
})

const OPTIONS = { worktreeGlob: 'worktrees/*', extraField: 'Iteration' }

test('the pane shows the stage, the merge verdict, questions and dependencies', { options: OPTIONS }, async ($, on) => {
  fakeHost(on)
  mock.store(on)
  mock.clock(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
    // No review recorded: that's the stage it's at, and why it can't merge.
    expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('▶')
    expect((await ui.find({ type: 'Text', text: /Not ready to merge/ }))).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /failing: phpstan/ }))).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /archived rows/ }))).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /Why not a command/ }))).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /Schedule exports/ }))).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /worktrees\/w2 still holds it/ }))).toBeTruthy()
    await ui.unmount()
  }

  // Marking the head reviewed moves the stage on.
  await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await ui.unmount()
})

test('stages: a merged PR whose issue is still open needs follow-up', () => {
  const snap = {
    repo: 'o/app', number: 42, title: 'x', url: '', state: 'OPEN', body: BODY, labels: [], assignees: [],
    subIssues: [], blockedBy: [], blocking: [], mentioned: [], worktree: null, fetchedAt: 0,
    pr: { number: 51, title: '', url: '', state: 'MERGED', isDraft: false, base: 'develop', head: '42-x', headSha: 'a', mergeable: 'UNKNOWN', mergeState: 'UNKNOWN', reviewDecision: null, checks: null, failing: [], pending: [], checkList: [], unresolved: [], hasTesting: true, closesIssue: true, above: [] },
  }
  const last = stages(snap).at(-1)
  expect(last?.state).toBe('current')
  expect(last?.note).toContain('issue still open')
  expect(openQuestions(snap)).toContain('Should the export include archived rows?')
})

test('settings: defaults, trunks and the worktree glob', () => {
  expect(configFrom(undefined).trunks).toEqual(['main', 'master', 'develop'])
  expect(configFrom({ trunks: ' trunk , release ' }).trunks).toEqual(['trunk', 'release'])
  expect(configFrom({ statusField: '' }).statusField).toBe('Status')
  const glob = globPattern('worktrees/*')
  expect(dirsIn('make test -C ./worktrees/w3 && cd /repo/worktrees/w4', glob)).toEqual(['/repo/worktrees/w4', './worktrees/w3'])
  expect(dirsIn('ls worktrees/w3')).toEqual([])
  expect(globPattern('')).toBeUndefined()
})

test('the board shows the extra field it is set to', { options: OPTIONS }, async ($, on) => {
  fakeHost(on)
  mock.store(on)
  mock.clock(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /iteration: Iteration 2/ }))?.text).toContain('board: In Progress')
  await ui.unmount()
})

test('switching issue during a fetch shows the new issue, not the old one', async ($, on) => {
  const clock = mock.clock(on)
  const slow: NonNullable<HostOptions['slowIssue']> = { number: 41, sleep: ms => clock.sleep(ms) }
  fakeHost(on, { slowIssue: slow })
  mock.store(on)
  await $.session.start(SESSION)
  const first = $.command.run({ ...RUN, command: 'factory', args: 'o/app#41' })
  // Switch only once the fetch of #41 is under way.
  for (let i = 0; i < 50 && !slow.isStarted; i++) await clock.settle()
  expect(slow.isStarted).toBe(true)
  const second = $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await clock.advance(2_000)
  await Promise.all([first, second])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  expect(await ui.find({ type: 'Text', text: /Issue 41/ })).toBeUndefined()
  await ui.unmount()
})

test('a token without the project scope still loads the issue, without the board', async ($, on) => {
  fakeHost(on, { noProjectScope: true })
  mock.store(on)
  mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  expect(await ui.find({ type: 'Text', text: /board:/ })).toBeUndefined()
  await ui.unmount()
})

test('a cd into a feature-branch checkout follows its issue', async ($, on) => {
  fakeHost(on)
  mock.store(on)
  const clock = mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  await $.session.start(SESSION)
  await $.tool.call({ tool: 'Bash', command: 'cd /work/wt && make test' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Add CSV export/ }))?.text).toContain('#42')
  await ui.unmount()
})

test('a reviewer subagent records its review when it reports, not when it starts', async ($, on) => {
  fakeHost(on)
  mock.store(on)
  mock.clock(on)
  on('agent.spawn', () => ({ model: 'm', agentId: 'r1' }))
  on('agent.spawn', { prompt: /fix/ }, () => ({ model: 'm', agentId: 'f1' }))
  on('agent.report', () => ({ text: 'done' }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const review = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const text = (await ui.find({ type: 'Text', text: /Independent review/ }))?.text
    await ui.unmount()

    return text
  }

  // A subagent that is no reviewer, though its prompt names the head, records nothing.
  await $.agent.spawn({ tool_use_id: 't1', subagentType: 'general-purpose', description: 'review', provider: { plugin: 'engine', tier: 'core' } as const, parentModel: 'm', background: true, fork: false, prompt: 'Address the review findings on abcdef1 and fix them' })
  await $.agent.report({ agentId: 'f1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '' })
  expect(await review()).not.toContain('covers')

  await $.agent.spawn({ tool_use_id: 't1', subagentType: 'general-purpose', description: 'review', provider: { plugin: 'engine', tier: 'core' } as const, parentModel: 'm', background: true, fork: false, prompt: 'You are reviewing a code change you have never seen before. Diff range: a...b (head commit abcdef1)' })
  expect(await review()).not.toContain('covers')
  await $.agent.report({ agentId: 'r1', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '## Findings\nNo findings' })
  expect(await review()).toContain('covers abcdef1')
})

/** A PR that passes every check, to take one condition away at a time. */
const READY: Snapshot = {
  repo: 'o/app', number: 42, title: 'x', url: '', state: 'OPEN', body: BODY, labels: [], assignees: [],
  subIssues: [], blockedBy: [], blocking: [], mentioned: [], fetchedAt: 0, reviewedSha: 'h1',
  pr: { number: 51, title: '', url: '', state: 'OPEN', isDraft: false, base: 'main', head: '42-x', headSha: 'h1', mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewDecision: 'APPROVED', checks: 'SUCCESS', failing: [], pending: [], checkList: [], unresolved: [], hasTesting: true, closesIssue: true, above: [] },
}
const withPr = (pr: Partial<NonNullable<Snapshot['pr']>>, snap: Partial<Snapshot> = {}): Snapshot => ({ ...READY, ...snap, pr: { ...READY.pr!, ...pr } })

test('the merge verdict is ready only when every condition holds', () => {
  expect(mergeChecks(READY).verdict).toBe('ready')
  expect(mergeChecks(withPr({ checks: null, reviewDecision: null })).verdict).toBe('ready')
  // Until GitHub has decided, it's neither ready nor blocked.
  expect(mergeChecks(withPr({ mergeable: 'UNKNOWN' })).verdict).toBe('pending')
  expect(mergeChecks(withPr({ mergeState: 'UNKNOWN' })).verdict).toBe('pending')
  expect(mergeChecks(withPr({ mergeState: 'UNKNOWN', isDraft: true })).verdict).toBe('blocked')
  const blocked: [string, Snapshot][] = [
    ['branch protection', withPr({ mergeState: 'BLOCKED' })],
    ['an approval required', withPr({ reviewDecision: 'REVIEW_REQUIRED' })],
    ['changes requested', withPr({ reviewDecision: 'CHANGES_REQUESTED' })],
    ['a draft', withPr({ isDraft: true })],
    ['a closed PR', withPr({ state: 'CLOSED' })],
    ['failing checks', withPr({ checks: 'FAILURE', failing: ['lint'] })],
    ['conflicts', withPr({ mergeable: 'CONFLICTING' })],
    ['behind its base', withPr({ mergeState: 'BEHIND' })],
    ['an open thread', withPr({ unresolved: [{ path: 'a', author: 'b', text: 'c' }] })],
    ['a review of an older head', withPr({}, { reviewedSha: 'h0' })],
    ['a review with findings to triage', withPr({}, { reviewClean: false })],
    ['no review', withPr({}, { reviewedSha: undefined })],
    ['an unmerged PR below', withPr({ base: '41-y', below: { repo: 'o/app', number: 50, title: '', state: 'OPEN', isPr: true } })],
    ['an open blocker', withPr({}, { blockedBy: [{ repo: 'o/app', number: 40, title: '', state: 'OPEN', isPr: false }] })],
  ]
  for (const [why, snap] of blocked) expect([why, mergeChecks(snap).verdict]).toEqual([why, 'blocked'])
})

test('a reviewer report passes only when its Findings say No findings', () => {
  expect(reportIsClean('## Acceptance criteria\n| a |\n\n## Findings\nNo findings')).toBe(true)
  expect(reportIsClean('## Findings\n### F1: a bug\n- Severity: blocker')).toBe(false)
  expect(reportIsClean('All done, No findings here')).toBe(false)
})

test('hold markers come from the settings, not the plugin', () => {
  const held = { ...READY, title: '[Needs decision] Export' }
  expect(stages(held)[0]?.state).toBe('done')
  const cfg = configFrom({ holdMarkers: '[needs decision]' })
  expect(stages(held, null, cfg)[0]).toEqual({ label: 'Ticket ready', state: 'current', note: 'title says [needs decision]' })
  expect(openQuestions(held, cfg)[0]).toContain('[needs decision]')
})

test('a review that raised findings stays to triage until confirmed', async ($, on) => {
  fakeHost(on)
  mock.store(on)
  mock.clock(on)
  on('agent.spawn', () => ({ model: 'm', agentId: 'r2' }))
  on('agent.report', () => ({ text: 'done' }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await $.agent.spawn({ tool_use_id: 't2', subagentType: 'general-purpose', description: 'review', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false, prompt: 'You are reviewing a code change you have never seen before. (head commit abcdef1)' })
  await $.agent.report({ agentId: 'r2', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '## Findings\n### F1: a blocker' })
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review —/ }))?.text).toContain('raised findings')
  await ui.unmount()
  await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await ui.unmount()
})

test('marking reviewed covers the head the pane showed, not one pushed since', async ($, on) => {
  fakeHost(on)
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  PR.headRefOid = '9999999aaaaaaa'
  try {
    await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('new commits since the last review')
    expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed abcdef1, head is 9999999')
    await ui.unmount()
  } finally {
    PR.headRefOid = 'abcdef1234567890'
  }
})

/** A store the test can read and write directly, as another session would. */
function keptStore(on: On) {
  const kept = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => {
    kept.set(e.key, e.value)

    return { value: undefined }
  })

  return kept
}

test('marking reviewed with no issue followed says to pick one', async ($, on) => {
  fakeHost(on)
  keptStore(on)
  mock.clock(on)
  await $.session.start(SESSION)
  expect(JSON.stringify(await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' }))).toContain('No issue is followed')
})

test('with no PR shown, marking reviewed needs the commit and records the one named', async ($, on) => {
  const noPr = { isOn: true }
  fakeHost(on, { noPr })
  const kept = keptStore(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })

  // The PR opens after the pane last looked: a bare mark is refused and nothing is stored.
  noPr.isOn = false
  expect(JSON.stringify(await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' }))).toContain('/factory reviewed <commit>')
  expect([...kept.keys()].filter(k => k.startsWith('reviewed:'))).toEqual([])

  // Naming a commit records that commit, not the head fetched now.
  await $.command.run({ ...RUN, command: 'factory', args: 'reviewed 1234567' })
  await clock.settle()
  expect(kept.get('reviewed:o/app#51')).toEqual({ sha: '1234567', isClean: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed 1234567, head is abcdef1')
  await ui.unmount()
})

test('a newer review another session stored shows after this one recorded its own', async ($, on) => {
  fakeHost(on)
  const kept = keptStore(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  // The refresh the mark started finishes before the other session writes.
  await clock.settle()
  PR.headRefOid = '9999999aaaaaaa'
  try {
    kept.set('reviewed:o/app#51', { sha: '9999999aaaaaaa', isClean: true })
    await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers 9999999')
    await ui.unmount()
  } finally {
    PR.headRefOid = 'abcdef1234567890'
  }
})

test('the pane button records the head it showed', async ($, on) => {
  fakeHost(on)
  mock.store(on)
  const clock = mock.clock(on)
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  PR.headRefOid = '9999999aaaaaaa'
  try {
    await ui.press({ key: 'reviewed' })
    await clock.settle()
    await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
    expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed abcdef1, head is 9999999')
  } finally {
    PR.headRefOid = 'abcdef1234567890'
    await ui.unmount()
  }
})

test('a review recorded during a refresh survives that refresh', async ($, on) => {
  const clock = mock.clock(on)
  fakeHost(on)
  // A store whose reads can be held, so a refresh reads it before the review is written.
  const kept = new Map<string, unknown>()
  const hold = { isOn: false, isStarted: false }
  on('store.get', async (_, e) => {
    if (hold.isOn && e.key.startsWith('reviewed:')) {
      hold.isStarted = true
      const before = kept.get(e.key)
      await clock.sleep(1_000)

      return { value: before }
    }

    return { value: kept.get(e.key) }
  })
  on('store.set', (_, e) => {
    kept.set(e.key, e.value)

    return { value: undefined }
  })
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  hold.isOn = true
  const refreshing = $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
  for (let i = 0; i < 50 && !hold.isStarted; i++) await clock.settle()
  expect(hold.isStarted).toBe(true)
  hold.isOn = false
  await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  await clock.advance(2_000)
  await refreshing
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await ui.unmount()
})

test('a refresh that starts while a review is being stored keeps it', async ($, on) => {
  const clock = mock.clock(on)
  fakeHost(on)
  // An older review is stored already: the new one must not lose to it.
  const kept = new Map<string, unknown>([['reviewed:o/app#51', { sha: '0000000aaaaaaa', isClean: true }]])
  const hold = { isOn: false, isStarted: false }
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async (_, e) => {
    if (hold.isOn) {
      hold.isStarted = true
      await clock.sleep(1_000)
    }
    kept.set(e.key, e.value)

    return { value: undefined }
  })
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  hold.isOn = true
  const marking = $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  for (let i = 0; i < 50 && !hold.isStarted; i++) await clock.settle()
  expect(hold.isStarted).toBe(true)
  hold.isOn = false
  // This refresh reads the store before the write lands.
  await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
  // While the write is still under way, the pane shows the new review, not the stored one.
  const during = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await during.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await during.unmount()
  await clock.advance(2_000)
  await marking
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await ui.unmount()
})

test('a review that fails to save is reported and never stands over the store', async ($, on) => {
  fakeHost(on)
  const clock = mock.clock(on)
  const kept = new Map<string, unknown>([['reviewed:o/app#51', { sha: '0000000aaaaaaa', isClean: true }]])
  const fail = { isOn: false }
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => {
    if (fail.isOn) throw new Error('disk full')
    kept.set(e.key, e.value)

    return { value: undefined }
  })
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  fail.isOn = true
  expect(JSON.stringify(await $.command.run({ ...RUN, command: 'factory', args: 'reviewed' }))).toContain("Couldn't save the review")
  fail.isOn = false
  await clock.settle()
  await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed 0000000, head is abcdef1')
  await ui.unmount()
})

test('a refresh that saw a review whose save then failed is corrected', async ($, on) => {
  fakeHost(on)
  const clock = mock.clock(on)
  const kept = new Map<string, unknown>([['reviewed:o/app#51', { sha: '0000000aaaaaaa', isClean: true }]])
  const hold = { isOn: false, isStarted: false }
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async () => {
    if (hold.isOn) {
      hold.isStarted = true
      await clock.sleep(1_000)
    }
    throw new Error('disk full')
  })
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  hold.isOn = true
  const marking = $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  for (let i = 0; i < 50 && !hold.isStarted; i++) await clock.settle()
  hold.isOn = false
  // This refresh sees the review while it is being written, and draws it.
  await $.command.run({ ...RUN, command: 'factory', args: 'refresh' })
  await clock.advance(2_000)
  expect(JSON.stringify(await marking)).toContain("Couldn't save the review")
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed 0000000, head is abcdef1')
  await ui.unmount()
})

test('two overlapping saves that both fail leave the stored review showing', async ($, on) => {
  fakeHost(on)
  const clock = mock.clock(on)
  const kept = new Map<string, unknown>([['reviewed:o/app#51', { sha: '0000000aaaaaaa', isClean: true }]])
  let held = 0
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async () => {
    held++
    await clock.sleep(1_000 * held)
    throw new Error('disk full')
  })
  on('agent.spawn', () => ({ model: 'm', agentId: 'r3' }))
  on('agent.report', () => ({ text: 'done' }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await $.agent.spawn({ tool_use_id: 't3', subagentType: 'general-purpose', description: 'review', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false, prompt: 'You are reviewing a code change you have never seen before. (head commit abcdef1)' })
  // The reviewer's save starts first and fails first; the developer's starts second and fails last.
  const reporting = $.agent.report({ agentId: 'r3', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '## Findings\n### F1: a blocker' })
  await clock.settle()
  const marking = $.command.run({ ...RUN, command: 'factory', args: 'reviewed' })
  await clock.advance(5_000)
  await Promise.all([reporting, marking])
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review of the head/ }))?.text).toContain('reviewed 0000000, head is abcdef1')
  await ui.unmount()
})

test('a slow save that succeeds after a newer one failed still shows', async ($, on) => {
  fakeHost(on)
  const clock = mock.clock(on)
  const kept = new Map<string, unknown>([['reviewed:o/app#51', { sha: '0000000aaaaaaa', isClean: true }]])
  let calls = 0
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async (_, e) => {
    calls++
    if (calls === 1) {
      // The reviewer's save is slow, and succeeds.
      await clock.sleep(3_000)
      kept.set(e.key, e.value)

      return { value: undefined }
    }
    throw new Error('disk full')
  })
  on('agent.spawn', () => ({ model: 'm', agentId: 'r4' }))
  on('agent.report', () => ({ text: 'done' }))
  await $.session.start(SESSION)
  await $.command.run({ ...RUN, command: 'factory', args: 'o/app#42' })
  await $.agent.spawn({ tool_use_id: 't4', subagentType: 'general-purpose', description: 'review', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false, prompt: 'You are reviewing a code change you have never seen before. (head commit abcdef1)' })
  const reporting = $.agent.report({ agentId: 'r4', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, status: 'completed', text: '## Findings\nNo findings' })
  await clock.settle()
  // A newer, hand-made mark of another commit fails while the reviewer's save is still under way.
  expect(JSON.stringify(await $.command.run({ ...RUN, command: 'factory', args: 'reviewed 1234567' }))).toContain("Couldn't save the review")
  await clock.advance(5_000)
  await reporting
  await clock.settle()
  expect(kept.get('reviewed:o/app#51')).toEqual({ sha: 'abcdef1234567890', isClean: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Independent review/ }))?.text).toContain('covers abcdef1')
  await ui.unmount()
})
