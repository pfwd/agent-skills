import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { configFrom, dependencyRefs, dirsIn, globPattern, openQuestions, parseRef, stages } from './model'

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
  headRefOid: 'abcdef1234567890',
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

/** Stands in for `gh` and `git` on the host. */
function fakeHost(on: On) {
  on('session.cwd', () => ({ value: '/work' }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    const argv = e.argv.join(' ')
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv.startsWith('bash -c')) return ok('worktrees/w2\t42-csv-export\n')
    if (argv.includes('rev-parse --abbrev-ref')) return ok('develop\n')
    if (argv.includes('remote get-url')) return ok('git@github.com:o/app.git\n')
    if (argv.includes('issue(number')) return ok(JSON.stringify(ISSUE))
    if (argv.startsWith('gh api graphql')) {
      return ok(JSON.stringify({ data: { d0: { issueOrPullRequest: { __typename: 'Issue', number: 40, title: 'Report table', state: 'OPEN' } }, stack: { above: { nodes: [] } } } }))
    }

    return { value: { exitCode: 1, stdout: '', stderr: 'unexpected', isStdoutTruncated: false, isStderrTruncated: false } }
  })
}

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
    pr: { number: 51, title: '', url: '', state: 'MERGED', isDraft: false, base: 'develop', head: '42-x', headSha: 'a', mergeable: 'UNKNOWN', mergeState: 'UNKNOWN', reviewDecision: null, checks: null, failing: [], pending: [], unresolved: [], hasTesting: true, closesIssue: true, above: [] },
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
