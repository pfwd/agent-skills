import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { Board, BoardFilter, BoardRow, JobLog, Ref, Snapshot, Target } from '../types'
import { boardRepos, fetchBoard, fetchReleases, fetchSearch, MAX_RELEASE_REPOS } from './board'
import { fetchSnapshot, issueForPr, repoOfDir, targetFromDir } from './github'
import type { Run } from './github'
import { BOARD_SECTION, RELEASES_SECTION, boardCounts, configFrom, dirsIn, globPattern, mergeChecks, openQuestions, parseRef, RECENT_DAYS, stages, statusLine } from './model'
import type { Config, StageState } from './model'

const PANE = 'issue-factory'
const TITLE = 'Issue factory'
const POLL_MS = 120_000

const BOARD = 'issue-factory-board'
const BOARD_TITLE = 'Issue board'
const BOARD_POLL_MS = 300_000
/** From this width the dashboard draws the list and the selected ticket side by side. */
const SPLIT_COLUMNS = 120

// Change a tag when that value's fields change: it declines what an earlier version stored.
const targetAtom = atom({ plugin: 'issue-factory', key: 'target' } as const, null, { shape: 'target-2' })
const snapAtom = atom({ plugin: 'issue-factory', key: 'snapshot' } as const, null, { shape: 'snapshot-3' })
const statusRef = { plugin: 'issue-factory', key: 'status' } as const
const boardAtom = atom({ plugin: 'issue-factory', key: 'board' } as const, null, { shape: 'board-3' })
const NO_FILTER: BoardFilter = { section: '', text: '', repo: '', view: 'recent', milestone: '' }
const filterAtom = atom({ plugin: 'issue-factory', key: 'boardFilter' } as const, NO_FILTER, { shape: 'board-filter-2' })
const logsAtom = atom({ plugin: 'issue-factory', key: 'jobLogs' } as const, {}, { shape: 'job-logs-1' })
const selectedAtom = atom({ plugin: 'issue-factory', key: 'boardSelected' } as const, null, { shape: 'board-selected-1' })
const boardStatusRef = { plugin: 'issue-factory', key: 'boardStatus' } as const
const detailAtom = atom({ plugin: 'issue-factory', key: 'boardDetail' } as const, null, { shape: 'board-detail-2' })

const reviewedKey = (repo: string, pr: number) => `reviewed:${repo}#${pr}`

/** A stored review: the head it covered, and whether it raised findings still to triage. */
type Review = { sha: string; isClean: boolean }

function readReview(stored: unknown): Review | undefined {
  // An earlier version stored the bare commit id of a review.
  if (typeof stored === 'string') return { sha: stored, isClean: true }
  if (stored && typeof stored === 'object' && typeof (stored as Review).sha === 'string') {
    return { sha: (stored as Review).sha, isClean: (stored as Review).isClean !== false }
  }

  return undefined
}

/** Whether a reviewer's report raised nothing: its Findings section says "No findings". */
export function reportIsClean(text: string): boolean {
  const findings = text.split(/^#{1,3}\s*Findings\s*$/im)[1]

  return findings !== undefined && /^\s*No findings\b/i.test(findings)
}

// Module variables start over at a reload; nothing drawn depends on them.
let inFlight: Promise<void> | undefined
const dirCache = new Map<string, string>()
/**
 * The target last written. A dispatch reads `$.state` as it stood when the dispatch began,
 * so a refresh already running checks this, not the state, to see a switch made meanwhile.
 */
let latest: Target | undefined
/** The snapshot last written, for the same reason. */
let latestSnap: Snapshot | null | undefined

/** The followed issue as last written, for any code but drawing (which reads `$.state` to redraw). */
const currentTarget = async ($: EngineInterface): Promise<Target | null> =>
  latest !== undefined ? latest : ((await read($, targetAtom)) ?? null)
const currentSnap = async ($: EngineInterface): Promise<Snapshot | null> =>
  latestSnap !== undefined ? latestSnap : ((await read($, snapAtom)) ?? null)

async function writeSnap($: EngineInterface, fn: (s: Snapshot | null) => Snapshot | null) {
  const base = await currentSnap($)
  const value = fn(base ?? null)
  latestSnap = value
  await update($, snapAtom, () => value)
}
/**
 * Reviews recorded by this copy, by store key, with the write's sequence number. One wins over
 * the store only in a refresh that began before it was written (whose read may predate it);
 * any later refresh reads the store, so a newer review written elsewhere shows.
 */
const recorded = new Map<string, { review: Review; seq: number; isWriting: boolean }>()
let seq = 0
/** Review subagents still running, by agent id: the PR head each was briefed on. */
const reviewing = new Map<string, { repo: string; pr: number; sha: string }>()

// The first line of the independent-review skill's brief, which marks a reviewer subagent.
const REVIEW_BRIEF = /you are reviewing a code change/i

const sameIssue = (a?: Target | null, b?: Target | null) => !!a && !!b && a.repo === b.repo && a.number === b.number

// The settings, set by `register` from the plugin's options.
let cfg: Config = configFrom(undefined)

const runner =
  ($: EngineInterface): Run =>
  (argv, cwd) =>
    $.process.run(argv, { cwd, timeoutMs: 30_000 })

const join = (cwd: string, p: string) => (p.startsWith('/') ? p : `${cwd.replace(/\/$/, '')}/${p.replace(/^\.\//, '')}`)

async function setStatus($: EngineInterface, isLoading: boolean, error?: string) {
  await $.state.set(statusRef, error ? { isLoading, error } : { isLoading })
}

async function refresh($: EngineInterface): Promise<void> {
  if (inFlight) {
    // A refresh is under way; it fetches again if the target changed meanwhile.
    return inFlight
  }
  // The issue this flight last fetched, written or failed: checked against the followed one when it ends.
  let fetchedFor: Target | undefined
  inFlight = (async () => {
    try {
      // Fetch until the issue fetched is still the one followed, so a switch mid-fetch never shows the old issue.
      for (let round = 0; round < 3; round++) {
        // Reviews this copy records after this point may be newer than the store read below.
        const startedAt = seq
        const target = await currentTarget($)
        if (!target) return
        fetchedFor = target
        await setStatus($, true)
        const cwd = await $.session.cwd()
        // The review mark is keyed by PR, so look it up once the PR is known.
        let snap = await fetchSnapshot(runner($), target, cwd, cfg)
        if (latest && !sameIssue(target, latest)) continue
        if (snap.pr) {
          const key = reviewedKey(snap.repo, snap.pr.number)
          const stored = readReview(await $.store.get(key))
          const mine = recorded.get(key)
          // While the write is under way the store may not hold it yet, whenever the refresh began.
          const isNewer = mine !== undefined && (mine.isWriting || mine.seq > startedAt)
          if (mine && !isNewer) recorded.delete(key)
          const review = isNewer ? mine.review : (stored ?? mine?.review)
          if (review) snap = { ...snap, reviewedSha: review.sha, reviewClean: review.isClean }
        }
        // Check again with nothing awaited before the write: a switch made while the review
        // store was read must not get this issue's snapshot.
        if (latest && !sameIssue(target, latest)) continue
        const written = snap
        latestSnap = written
        await update($, snapAtom, () => written)
        await setStatus($, false)
        $.ui.status(statusLine(snap, target, cfg))

        return
      }
      await setStatus($, false)
    } catch (err) {
      await setStatus($, false, err instanceof Error ? err.message : String(err))
    } finally {
      inFlight = undefined
      // A switch that joined this flight after its last check was never fetched: fetch it now.
      if (latest && fetchedFor && !sameIssue(latest, fetchedFor)) $.clock.after(0, () => refresh($))
    }
  })()

  return inFlight
}

async function track($: EngineInterface, next: Omit<Target, 'isPinned'>, isPinned: boolean) {
  const current = await currentTarget($)
  if (!isPinned && current?.isPinned) return
  const same = current && current.repo === next.repo && current.number === next.number
  if (same && current.isPinned === isPinned && (current.branch === next.branch || !next.branch)) return
  const written: Target = { ...next, branch: next.branch ?? (same ? current.branch : undefined), isPinned }
  latest = written
  await update($, targetAtom, () => written)
  // The dashboard shows a row's ticket only while the ticket follows that row.
  const detail = latestDetail !== undefined ? latestDetail : await read($, detailAtom)
  if (detail && detail !== `${written.repo}#${written.number}`) await setDetail($, null)
  if (!same) await writeSnap($, () => null)
  await refresh($)
}

/** Follow a checkout the session works in, when its branch is a feature branch. */
async function followDir($: EngineInterface, dir: string) {
  const abs = join(await $.session.cwd(), dir)
  // A folder already looked at is looked at again only after a branch switch clears the cache.
  const seen = dirCache.get(abs)
  if (seen === '') return
  if (seen) {
    const t = await currentTarget($)
    if (t?.isPinned || (t && `${t.repo}#${t.number}` === seen)) return
  }
  const found = await targetFromDir(runner($), abs)
  dirCache.set(abs, found ? `${found.repo}#${found.number}` : '')
  if (found) await track($, found, false)
}

/** Records that a review covered `sha` of a PR, and shows it if the pane follows that PR. */
async function recordReview($: EngineInterface, repo: string, pr: number, sha: string, isClean: boolean) {
  const review: Review = { sha, isClean }
  const key = reviewedKey(repo, pr)
  const entry = { review, seq: ++seq, isWriting: true }
  recorded.set(key, entry)
  try {
    await $.store.set(key, review)
  } catch (err) {
    // Not saved: it must not stand over the store. Remove it unless a newer record has replaced
    // it, and put nothing back: a saved review is in the store, and one still being saved draws
    // itself when its save ends. Redraw once any refresh that saw this one has finished.
    if (recorded.get(key) === entry) recorded.delete(key)
    const running = inFlight
    $.clock.after(0, async () => {
      await running
      await refresh($)
    })
    throw err
  }
  // Numbered once written: a refresh that starts from now on reads it from the store.
  entry.seq = ++seq
  entry.isWriting = false
  await writeSnap($, s => (s?.pr && s.repo === repo && s.pr.number === pr ? { ...s, reviewedSha: sha, reviewClean: isClean } : s))
  const fresh = await currentSnap($)
  if (fresh) $.ui.status(statusLine(fresh, await currentTarget($), cfg))
}

/**
 * Records a review the developer vouches for, findings triaged. It covers the head the pane
 * showed (or `sha`), never one fetched now: a commit pushed since was not reviewed.
 */
async function markReviewed($: EngineInterface, sha?: string): Promise<string> {
  let snap = await currentSnap($)
  if (!snap?.pr) {
    // The pane showed no head, so one fetched now can be vouched for only by naming it.
    if (!(await currentTarget($))) return 'No issue is followed yet: /factory owner/repo#n picks one.'
    if (!sha) return 'The pane shows no PR yet: check its head, then run /factory reviewed <commit>.'
    await refresh($)
    snap = await currentSnap($)
  }
  if (!snap?.pr) return 'No PR found for the issue the pane follows.'
  const shown = snap.pr.headSha
  const covered = sha && !shown.startsWith(sha) ? sha : shown
  try {
    await recordReview($, snap.repo, snap.pr.number, covered, true)
  } catch (err) {
    return `Couldn't save the review: ${err instanceof Error ? err.message : String(err)}`
  }
  void refresh($)

  return `Recorded an independent review of ${snap.repo}#${snap.pr.number} at ${covered.slice(0, 7)}.`
}

// The dashboard. Its filter, like the target, is kept here as last written, since a dispatch
// reads `$.state` as it stood when the dispatch began.
let latestFilter: BoardFilter | undefined
/** The board last written, for moving the focus ring to its first row. */
let latestBoard: Board | undefined
let boardInFlight: Promise<void> | undefined
let isBoardOpen = false

const currentFilter = async ($: EngineInterface): Promise<BoardFilter> => latestFilter ?? (await read($, filterAtom)) ?? NO_FILTER
const sameFilter = (a: BoardFilter, b: BoardFilter) =>
  a.section === b.section &&
  a.text === b.text && a.repo === b.repo && a.view === b.view && a.milestone === b.milestone

/** The review a PR has, as the ticket pane records it (this copy's own record first). */
async function reviewOf($: EngineInterface, repo: string, pr: number): Promise<Review | undefined> {
  const key = reviewedKey(repo, pr)

  return recorded.get(key)?.review ?? readReview(await $.store.get(key))
}

async function refreshBoard($: EngineInterface): Promise<void> {
  if (boardInFlight) return boardInFlight
  boardInFlight = (async () => {
    let fetching: BoardFilter | undefined
    try {
      // Fetch until the filter fetched is still the one set, so a change mid-fetch is never lost.
      for (let round = 0; round < 3; round++) {
        // The tab as shown: a stored filter with none, or a dropped one, means the first tab.
        const stored = await currentFilter($)
        const filter = { ...stored, section: sectionOf(stored) }
        fetching = filter
        await $.state.set(boardStatusRef, { isLoading: true })
        const section = sectionOf(filter)
        const search = cfg.sections.find(x => x.name === section)
        const lookup = (repo: string, pr: number) => reviewOf($, repo, pr)
        const board =
          section === BOARD_SECTION
            ? await fetchBoard(runner($), cfg, filter, lookup, Date.now())
            : section === RELEASES_SECTION
              ? await releasesBoard($, filter)
              : search
              ? await fetchSearch(runner($), cfg, filter, search, lookup, Date.now())
              : undefined
        if (!board) throw new Error('No board or search section is set: see /config.')
        const now = await currentFilter($)
        if (!sameFilter(filter, { ...now, section: sectionOf(now) })) continue
        latestBoard = board
        await update($, boardAtom, () => board)
        await $.state.set(boardStatusRef, { isLoading: false })

        return
      }
      // The filter kept changing: fetch again once this flight has ended.
      $.clock.after(0, () => refreshBoard($))
    } catch (err) {
      // A fetch for a filter since changed failed: fetch the current one rather than blame it.
      const now = await currentFilter($)
      if (fetching && !sameFilter(fetching, { ...now, section: sectionOf(now) })) {
        await $.state.set(boardStatusRef, { isLoading: false })
        $.clock.after(0, () => refreshBoard($))
      } else {
        await $.state.set(boardStatusRef, { isLoading: false, error: err instanceof Error ? err.message : String(err) })
      }
    } finally {
      boardInFlight = undefined
    }
  })()

  return boardInFlight
}

async function setFilter($: EngineInterface, patch: Partial<BoardFilter>) {
  // Another tab or filter lists other rows: the selection starts again at the first.
  await select($, null)
  const next = { ...(await currentFilter($)), ...patch }
  latestFilter = next
  await update($, filterAtom, () => next)
  await refreshBoard($)
  // On a tab change the ring goes to the first row with the marker, so Enter opens the row
  // marked. Not for a drop-down or the search box, where the person is still working; and not
  // if another change came since, which has moved on.
  const first = latestBoard?.rows[0]
  // Only onto the new tab's rows: a failed fetch leaves the previous tab's board in place.
  const isLoaded = latestBoard?.filter.section === sectionOf(next)
  if (patch.section !== undefined && latestFilter === next && isLoaded && first) {
    await $.ui.focus({ requestId: BOARD, key: rowKey(first) }).catch(() => undefined)
  }
}

/** The Releases tab's board: each repo's unreleased PRs, for the repos setting or the board's. */
async function releasesBoard($: EngineInterface, filter: BoardFilter): Promise<Board> {
  const now = Date.now()
  const repos = cfg.repos.length ? cfg.repos : await boardRepos(runner($), cfg, now)
  const shown = filter.repo ? repos.filter(r => r === filter.repo) : repos
  const releases = await fetchReleases(runner($), cfg, shown)
  const omitted = Math.max(0, shown.length - MAX_RELEASE_REPOS)

  return { title: RELEASES_SECTION, rows: [], repos, milestones: [], filter, isTruncated: false, releases, releasesOmitted: omitted, fetchedAt: now }
}

/** The dashboard's tabs: the board's, when one is set, the search sections, then Releases. */
function sections(): string[] {
  const hasBoard = !!cfg.boardOwner && !!cfg.boardNumber
  // The release view needs repos to look at: the setting's, or the board's.
  const hasRepos = cfg.repos.length > 0 || hasBoard

  return [...(hasBoard ? [BOARD_SECTION] : []), ...cfg.sections.map(x => x.name), ...(hasRepos ? [RELEASES_SECTION] : [])]
}

/** The tab a filter shows: its own, or the first when that tab no longer exists. */
function sectionOf(filter: BoardFilter): string {
  const all = sections()

  return all.includes(filter.section) ? filter.section : (all[0] ?? '')
}

const rowKey = (r: { repo: string; number: number }) => `row:${r.repo}#${r.number}`

// The selected row, as last written.
let latestSelected: string | null | undefined

async function select($: EngineInterface, key: string | null) {
  latestSelected = key
  await update($, selectedAtom, () => key)
}

/** Moves the selection by `by` rows and the focus ring with it, so Enter opens it. */
async function moveSelection($: EngineInterface, by: number) {
  const rows = (await read($, boardAtom))?.rows ?? []
  if (!rows.length) return
  const current = latestSelected !== undefined ? latestSelected : await read($, selectedAtom)
  const at = rows.findIndex(r => rowKey(r) === current)
  // With none chosen, the first row is the one marked, so a move starts from it.
  const next = rows[Math.min(rows.length - 1, Math.max(0, (at < 0 ? 0 : at) + by))]!
  await select($, rowKey(next))
  await $.ui.focus({ requestId: BOARD, key: rowKey(next) }).catch(() => undefined)
}

async function selectedRow($: EngineInterface): Promise<BoardRow | undefined> {
  const rows = (await read($, boardAtom))?.rows ?? []
  const current = latestSelected !== undefined ? latestSelected : await read($, selectedAtom)

  return rows.find(r => rowKey(r) === current) ?? rows[0]
}

/** The last lines of a failed job's log the ticket shows. */
const LOG_LINES = 30
/** Logs kept at once, oldest dropped first. */
const MAX_LOGS = 20

// The logs as last written (a dispatch reads `$.state` as it began).
let latestLogs: Record<string, JobLog> | undefined

async function writeLogs($: EngineInterface, fn: (all: Record<string, JobLog>) => Record<string, JobLog>, touched?: string) {
  const base = latestLogs ?? (await read($, logsAtom)) ?? {}
  const changed = fn(base)
  // The log just used moves to the end, so the least recently used goes first.
  const next = touched && touched in changed ? { ...Object.fromEntries(Object.entries(changed).filter(([k]) => k !== touched)), [touched]: changed[touched]! } : changed
  const keys = Object.keys(next)
  const kept = keys.length > MAX_LOGS ? Object.fromEntries(keys.slice(-MAX_LOGS).map(k => [k, next[k]!])) : next
  latestLogs = kept
  await update($, logsAtom, () => kept)
}

/**
 * Shows or hides a failed Actions job's log. The first show fetches it (`gh run view --job
 * <id> --log-failed`) and keeps its last lines; later ones show what was kept.
 */
async function toggleLog($: EngineInterface, repo: string, jobId: number) {
  const key = `${repo}:${jobId}`
  const all = latestLogs ?? (await read($, logsAtom)) ?? {}
  const had = all[key]
  if (had && (had.text !== undefined || had.isLoading)) {
    await writeLogs($, l => ({ ...l, [key]: { ...had, isOpen: !had.isOpen } }), key)

    return
  }
  await writeLogs($, l => ({ ...l, [key]: { isOpen: true, isLoading: true } }), key)
  // Only the tail is kept, so it is taken on the host: a long log would be cut at the start
  // of what the plugin reads, and its end, where the error is, lost. The id and repo go as
  // arguments, never as shell text; pipefail keeps gh's own failure.
  const out = await $.process
    .run(['bash', '-c', 'set -o pipefail; gh run view --job "$1" --log-failed -R "$2" | tail -n 200 | tail -c 262144', 'job-log', String(jobId), repo], { timeoutMs: 60_000 })
    .catch((err: unknown) => ({ exitCode: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) }))
  // A hide pressed while it loaded stands.
  const isOpen = (latestLogs ?? {})[key]?.isOpen ?? true
  if (out.exitCode !== 0) {
    await writeLogs($, l => ({ ...l, [key]: { isOpen, error: out.stderr.trim().split('\n')[0] || `gh exited ${out.exitCode}` } }))

    return
  }
  await writeLogs($, l => ({ ...l, [key]: { isOpen, text: tailOfLog(out.stdout) } }))
}

/** A `--log-failed` log's last lines, each without the job and step columns before it. */
export function tailOfLog(log: string): string {
  const lines = log
    .split(/\r?\n/)
    .filter(l => l.trim())
    .map(l => l.split('\t').slice(2).join('\t') || l)

  return lines.slice(-LOG_LINES).join('\n') || '(the log is empty)'
}

const duration = (s?: number) => (s === undefined ? '' : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)

/** Opens an issue or PR in the browser, through `gh`, which knows the signed-in host. */
async function openInBrowser($: EngineInterface, repo: string, number: number) {
  const out = await $.process.run(['gh', 'browse', String(number), '-R', repo]).catch((err: unknown) => ({ exitCode: 1, stderr: String(err) }))
  if (out.exitCode !== 0) $.ui.toast(`Couldn't open ${repo}#${number}: ${out.stderr.trim().split('\n')[0] ?? ''}`)
}

async function copyText($: EngineInterface, text: string, what: string) {
  const copied = await $.ui.copy({ text })
  $.ui.toast(copied.isCopied ? `Copied ${what}: ${text}` : `Couldn't copy ${what}`)
}

/** A row's address as GitHub gave it, so it names the right host. */
const urlOf = (r: { repo: string; number: number; isPr?: boolean; url?: string }) =>
  r.url || `https://github.com/${r.repo}/${r.isPr ? 'pull' : 'issues'}/${r.number}`

async function openBoard($: EngineInterface) {
  // /factory board always lands on the list.
  await setDetail($, null)
  const { isPlaced } = await $.ui.open({ id: BOARD, title: BOARD_TITLE })
  isBoardOpen = isPlaced
  await refreshBoard($)
}

/**
 * Shows a row's ticket inside the dashboard, and pins the ticket pane to it too. The ticket is
 * drawn in the dashboard itself because a surface may not raise another pane's tab on a press.
 */
async function openTicket($: EngineInterface, row: BoardRow) {
  // A PR row whose issue isn't listed opens that issue; one that closes none opens the PR.
  const next = row.opens ?? { repo: row.repo, number: row.number, isPr: row.isPr || undefined }
  await setDetail($, `${next.repo}#${next.number}`)
  await track($, next, true)
}

async function closeTicket($: EngineInterface) {
  await setDetail($, null)
}

// The row the dashboard shows, as last written (a dispatch reads `$.state` as it began).
let latestDetail: string | null | undefined

async function setDetail($: EngineInterface, key: string | null) {
  latestDetail = key
  await update($, detailAtom, () => key)
}

/** The ticket, as the ticket pane draws it and the dashboard draws a row's. */
/**
 * The ticket, as the ticket pane draws it and the dashboard draws a row's. `keys` gives its quick
 * actions their hotkeys (the dashboard has its own); `columns` is the width it draws into.
 */
async function ticketView($: EngineInterface, e: RenderInput<'Pane'>, opts: { keys?: boolean; columns?: number } = {}) {
  const { Box, Text, Button, Link } = $.ui.resolve(e)
  const target = await read($, targetAtom)
  const snap = await read($, snapAtom)
  const { value: status } = await $.state.get(statusRef)
  const cols = Math.max(20, opts.columns ?? e.props.bodyColumns ?? 60)
  const keys = opts.keys ?? true
  const logs = (await read($, logsAtom)) ?? {}
  // A snapshot stored by an older version may have no check list.
  const checks = snap?.pr?.checkList ?? []
  const clip = (s: string, n = cols) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)

  if (!target) {
    return (
      <Box flexDirection="column">
        <Text dimColor>No issue yet.</Text>
        <Text dimColor>Work on a feature branch like 42-short-name, or run /factory owner/repo#42.</Text>
      </Box>
    )
  }
  if (!snap) {
    return (
      <Box flexDirection="column">
        <Text>
          {target.repo}#{target.number}
        </Text>
        <Text dimColor>{status?.error ? `Couldn't load: ${status.error}` : 'Loading from GitHub…'}</Text>
        {status?.error ? <Button key="retry" label="Retry" onPress={() => refresh($)} /> : null}
      </Box>
    )
  }

  const st = stages(snap, target, cfg)
  const merge = mergeChecks(snap, cfg)
  const questions = openQuestions(snap, cfg)
  const pr = snap.pr
  const current = st.find(s => s.state === 'current')
  const verdict =
    merge.verdict === 'ready'
      ? { text: 'Ready for you to merge', color: 'success' as const }
      : merge.verdict === 'merged'
        ? { text: 'Merged', color: 'merged' as const }
        : merge.verdict === 'pending'
          ? { text: 'Waiting on GitHub to work out whether it can merge', color: 'subtle' as const }
          : merge.verdict === 'none'
          ? { text: 'No PR yet', color: 'subtle' as const }
          : { text: 'Not ready to merge', color: 'warning' as const }

  if (e.props.placement === 'widget') {
    return (
      <Box flexDirection="column">
        <Text weight="bold">#{snap.number} {clip(snap.title, cols - 6)}</Text>
        <Text dimColor>{current ? current.label : 'All stages done'}</Text>
        <Text color={verdict.color}>{verdict.text}</Text>
      </Box>
    )
  }

  const glyph: Record<StageState, { mark: string; color?: 'success' | 'warning' | 'suggestion' | 'subtle' }> = {
    done: { mark: '✓', color: 'success' },
    current: { mark: '▶', color: 'suggestion' },
    warn: { mark: '!', color: 'warning' },
    todo: { mark: '·', color: 'subtle' },
    skip: { mark: '–', color: 'subtle' },
  }
  const refLine = (r: Ref, here: string) => {
    const closed = r.state === 'CLOSED' || r.state === 'MERGED'
    const name = r.repo && r.repo !== here ? `${r.repo.split('/')[1]}#${r.number}` : `#${r.number}`

    return (
      <Text dimColor={closed}>
        {'  '}
        <Text color={closed ? 'success' : r.state === 'UNKNOWN' ? 'subtle' : 'warning'}>{closed ? '✓' : r.state === 'UNKNOWN' ? '?' : '○'}</Text> {name}{' '}
        {clip(r.title || '', cols - name.length - 6)}
      </Text>
    )
  }
  const heading = (s: string) => (
    <Box marginTop={1}>
      <Text weight="bold" dimColor>
        {s}
      </Text>
    </Box>
  )
  const subClosed = snap.subIssues.filter(s => s.state === 'CLOSED').length
  const age = Math.round((Date.now() - snap.fetchedAt) / 1000)
  const ageText = age < 60 ? `${age}s ago` : `${Math.round(age / 60)}m ago`
  const meta = [
    snap.repo,
    snap.isPr ? `PR ${snap.state.toLowerCase()}` : snap.state.toLowerCase(),
    snap.milestone && `milestone: ${snap.milestone}`,
    ...snap.labels,
    snap.board?.status && `board: ${snap.board.status}`,
    snap.board?.extra && `${snap.board.extra.name.toLowerCase()}: ${snap.board.extra.value}`,
    snap.assignees.length ? `@${snap.assignees.join(', @')}` : undefined,
  ].filter(Boolean)

  const hasDeps =
    snap.blockedBy.length || snap.blocking.length || snap.parent || snap.subIssues.length || snap.mentioned.length || pr?.below || pr?.above.length

  return (
    <Box flexDirection="column">
      <Text weight="bold">
        #{snap.number} {clip(snap.title, cols - String(snap.number).length - 2)}
      </Text>
      <Text dimColor>{meta.join(' · ')}</Text>
      {pr ? (
        <Text>
          PR #{pr.number} <Text color={pr.state === 'MERGED' ? 'merged' : pr.isDraft ? 'subtle' : 'success'}>{pr.state === 'OPEN' ? (pr.isDraft ? 'draft' : 'ready') : pr.state.toLowerCase()}</Text>
          <Text dimColor>
            {' '}
            {clip(`${pr.head} → ${pr.base}`, cols - 18)}
          </Text>
        </Text>
      ) : (
        <Text dimColor>No PR yet{target.branch ? ` (branch ${target.branch})` : ''}</Text>
      )}
      {target.isPinned ? <Text dimColor>Pinned: /factory auto follows the branch again.</Text> : null}

      {heading('STAGE')}
      {st.map(s => (
        <Text dimColor={s.state === 'todo' || s.state === 'skip'}>
          <Text color={glyph[s.state].color}>{glyph[s.state].mark}</Text> {s.state === 'current' ? <Text weight="bold">{s.label}</Text> : s.label}
          {s.note ? <Text dimColor> — {clip(s.note, Math.max(10, cols - s.label.length - 6))}</Text> : null}
        </Text>
      ))}

      {heading('MERGE')}
      <Text color={verdict.color} weight="bold">
        {verdict.text}
      </Text>
      {merge.checks.map(c => (
        <Text dimColor={c.ok === true}>
          <Text color={c.ok === true ? 'success' : c.ok === false ? 'error' : 'subtle'}>{c.ok === true ? '✓' : c.ok === false ? '✗' : '–'}</Text> {c.label}
          {c.note ? <Text dimColor> — {clip(c.note, Math.max(10, cols - c.label.length - 6))}</Text> : null}
        </Text>
      ))}

      {checks.length ? heading(`CI (${checks.length})`) : null}
      {pr
        ? checks.slice(0, 40).map(c => {
            const isFailed = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(c.state)
            const isOk = ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.state)
            // Only a job that failed has failed steps for --log-failed to show.
            const hasLog = c.jobId !== undefined && ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(c.state)
            const ciRepo = pr.repo ?? snap.repo
            const log = c.jobId !== undefined ? logs[`${ciRepo}:${c.jobId}`] : undefined

            return (
              <Box flexDirection="column">
                <Box flexDirection="row" flexWrap="wrap" gap={1}>
                  <Text>
                    <Text color={isOk ? 'success' : isFailed ? 'error' : 'warning'}>{isOk ? '✓' : isFailed ? '✗' : '●'}</Text> {c.name}
                    <Text dimColor>
                      {' '}
                      {c.state.toLowerCase()}
                      {c.seconds !== undefined ? ` · ${duration(c.seconds)}` : ''}
                    </Text>
                  </Text>
                  {c.url ? <Link key={`ci-url:${c.name}:${c.jobId ?? ''}`} href={c.url} label="run" /> : null}
                  {hasLog ? (
                    <Button key={`ci-log:${c.jobId}`} plain label={log?.isOpen ? 'hide log' : 'show log'} onPress={() => toggleLog($, ciRepo, c.jobId!)} />
                  ) : null}
                </Box>
                {log?.isOpen ? (
                  log.isLoading ? (
                    <Text dimColor>Fetching the failed log…</Text>
                  ) : log.error ? (
                    <Text color="error">Couldn't fetch the log: {log.error}</Text>
                  ) : (
                    <Box borderStyle="single" paddingX={1} flexDirection="column">
                      <Text dimColor mono>
                        {log.text}
                      </Text>
                    </Box>
                  )
                ) : null}
              </Box>
            )
          })
        : null}

      {heading(`OPEN QUESTIONS${questions.length || pr?.unresolved.length ? ` (${questions.length + (pr?.unresolved.length ?? 0)})` : ''}`)}
      {questions.length === 0 && !pr?.unresolved.length ? <Text dimColor>None found in the issue or PR.</Text> : null}
      {questions.map(q => (
        <Text>
          <Text color="warning">?</Text> {q}
        </Text>
      ))}
      {(pr?.unresolved ?? []).slice(0, 8).map(t => (
        <Text>
          <Text color="warning">◆</Text> <Text dimColor>{t.path ? `${t.path} · ` : ''}{t.author}:</Text> {clip(t.text, cols * 2)}
        </Text>
      ))}

      {heading('DEPENDENCIES')}
      {!hasDeps ? <Text dimColor>None recorded.</Text> : null}
      {snap.blockedBy.length ? <Text>Blocked by</Text> : null}
      {snap.blockedBy.map(r => refLine(r, snap.repo))}
      {snap.blocking.length ? <Text>Blocking (waits on this)</Text> : null}
      {snap.blocking.map(r => refLine(r, snap.repo))}
      {snap.parent ? <Text>Parent</Text> : null}
      {snap.parent ? refLine(snap.parent, snap.repo) : null}
      {snap.subIssues.length ? (
        <Text>
          Sub-issues <Text dimColor>({subClosed}/{snap.subIssues.length} closed)</Text>
        </Text>
      ) : null}
      {snap.subIssues.slice(0, 12).map(r => refLine(r, snap.repo))}
      {pr?.below ? <Text>Stacked on</Text> : null}
      {pr?.below ? refLine(pr.below, snap.repo) : null}
      {pr?.above.length ? <Text>Stacked above it</Text> : null}
      {(pr?.above ?? []).map(r => refLine(r, snap.repo))}
      {snap.mentioned.length ? <Text>Named in Dependencies</Text> : null}
      {snap.mentioned.map(r => refLine(r, snap.repo))}

      <Box marginTop={1} flexDirection="row" flexWrap="wrap" gap={1}>
        <Button key="refresh" label={status?.isLoading ? 'Refreshing…' : 'Refresh'} onPress={() => refresh($)} />
        {pr && (snap.reviewedSha !== pr.headSha || snap.reviewClean === false) && pr.state === 'OPEN' ? (
          <Button key="reviewed" label={`Mark ${pr.headSha.slice(0, 7)} reviewed`} onPress={() => markReviewed($, pr.headSha).then(() => undefined)} />
        ) : null}
        <Link key="issue" href={snap.url} label="Issue" />
        {pr ? <Link key="pr" href={pr.url} label="PR" /> : null}
      </Box>
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        <Button key="qa-open" plain hotkey={keys ? 'o' : undefined} label="open in browser" onPress={() => openInBrowser($, snap.repo, snap.number)} />
        {pr ? <Button key="qa-branch" plain hotkey={keys ? 'c' : undefined} label="copy branch" onPress={() => copyText($, pr.head, 'the branch')} /> : null}
        <Button key="qa-url" plain hotkey={keys ? 'y' : undefined} label="copy URL" onPress={() => copyText($, snap.url, 'the URL')} />
      </Box>
      <Text dimColor>
        Updated {ageText}
        {status?.error ? ` · last refresh failed: ${clip(status.error, cols - 30)}` : ''}
      </Text>
    </Box>
  )
}

export const register: Register = (on, options) => {
  cfg = configFrom(options)
  const worktrees = globPattern(cfg.worktreeGlob)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'factory',
      description: 'Issue factory pane: /factory [owner/repo#n | URL | n | board | auto | refresh | reviewed]',
      argumentHint: '[owner/repo#n | board | auto | refresh | reviewed]',
    })
    const target = await currentTarget($)
    if (target) {
      void refresh($)
    } else {
      const found = await targetFromDir(runner($), e.cwd).catch(() => undefined)
      if (found) await track($, found, false)
    }
    if (await currentTarget($)) void $.ui.open({ id: PANE, title: TITLE })
    $.clock.every(POLL_MS, () => refresh($))
    $.clock.every(BOARD_POLL_MS, () => (isBoardOpen ? refreshBoard($) : undefined))
    // A reload mid-fetch leaves no fetch running: clear its loading mark so the pane fetches again.
    await $.state.set(boardStatusRef, { isLoading: false })

    return started
  })

  on('command.run', { command: 'factory' }, async ($, e) => {
    const arg = e.args.trim()
    const cwd = await $.session.cwd()
    const run = runner($)

    if (arg === 'board') {
      await openBoard($)
      const board = await read($, boardAtom)

      return { text: board ? `Issue board: ${board.rows.length} items.` : 'Issue board opened.' }
    }
    if (arg === 'reviewed' || arg.startsWith('reviewed ')) {
      const text = await markReviewed($, arg.split(/\s+/)[1])
      await $.ui.open({ id: PANE, title: TITLE })

      return { text }
    }
    if (arg === 'auto') {
      const t = await currentTarget($)
      if (t) {
        latest = { ...t, isPinned: false }
        await update($, targetAtom, () => ({ ...t, isPinned: false }))
      }
      const found = await targetFromDir(run, cwd).catch(() => undefined)
      if (found) await track($, found, false)
      await $.ui.open({ id: PANE, title: TITLE })

      return { text: 'Following the issue of the branch the session works on.' }
    }
    if (arg && arg !== 'refresh') {
      const ref = parseRef(arg, await repoOfDir(run, cwd))
      if (!ref) return { text: `Couldn't read "${arg}" as an issue: try owner/repo#12, an issue or PR URL, or a number.` }
      let next: Omit<Target, 'isPinned'> = { repo: ref.repo, number: ref.number }
      if (ref.isPr) {
        const issue = await issueForPr(run, ref.repo, ref.number).catch(() => undefined)
        // A PR that closes no issue is followed on its own.
        next = issue ?? { repo: ref.repo, number: ref.number, isPr: true }
      }
      await track($, next, true)
      await $.ui.open({ id: PANE, title: TITLE })

      return { text: `Following ${next.repo}#${next.number}. /factory auto goes back to following the branch.` }
    }

    if (!(await currentTarget($))) {
      const found = await targetFromDir(run, cwd).catch(() => undefined)
      if (found) await track($, found, false)
    } else {
      await refresh($)
    }
    await $.ui.open({ id: PANE, title: TITLE })
    const t = await currentTarget($)

    return { text: t ? `Issue factory: ${t.repo}#${t.number}.` : 'No feature branch here yet: /factory owner/repo#n picks an issue.' }
  })

  // Follow the checkouts the session works in, and refresh after GitHub-facing commands.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    let text = ''
    if (e.tool === 'Bash') text = e.command
    else if (e.tool === 'Edit' || e.tool === 'Write') text = e.file_path.replace(/\/[^/]*$/, '')

    if (text) {
      const dirs = e.tool === 'Bash' ? dirsIn(text, worktrees) : [text]
      if (e.tool === 'Bash' && /\bgit\b.*\b(switch|checkout|worktree)\b/.test(text)) dirCache.clear()
      if (dirs.length) $.clock.after(0, () => followDir($, dirs[dirs.length - 1]!))
      if (e.tool === 'Bash' && /\bgh\s+(pr|issue|stack|project)\b|\bgit\s+push\b/.test(text)) {
        $.clock.after(4_000, () => refresh($))
      }
    }

    return result
    // Watching must never change a call: a failure here replays what the call settled to.
  }).catch(($, e, next) => next(e))

  // A reviewer subagent briefed on the PR's head (the independent-review brief, naming the
  // head commit) records a review of that head once it reports back, not when it starts.
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    if (spawned.agentId && REVIEW_BRIEF.test(e.prompt)) {
      const snap = await currentSnap($)
      const head = snap?.pr?.headSha
      if (snap?.pr && head && [...e.prompt.matchAll(/\b[0-9a-f]{7,40}\b/g)].some(m => head.startsWith(m[0]))) {
        reviewing.set(spawned.agentId, { repo: snap.repo, pr: snap.pr.number, sha: head })
      }
    }

    return spawned
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    const reported = await next(e)
    const briefed = reviewing.get(e.agentId)
    if (briefed) {
      reviewing.delete(e.agentId)
      if (e.status === 'completed') await recordReview($, briefed.repo, briefed.pr, briefed.sha, reportIsClean(e.text))
    }

    return reported
  }).catch(($, e, next) => next(e))

  // The dashboard polls only while it is open.
  on('ui.close', async ($, e, next) => {
    if (e.id === BOARD) isBoardOpen = false

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: BOARD }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
    const filter = (await read($, filterAtom)) ?? NO_FILTER
    const board = await read($, boardAtom)
    const { value: status } = await $.state.get(boardStatusRef)
    // Drawn means open, after a reload too, whichever view shows; a board older than the poll
    // is fetched again. Not after an error: each redraw would try again at once.
    isBoardOpen = true
    if (!status?.isLoading && !status?.error && (!board || Date.now() - board.fetchedAt > BOARD_POLL_MS)) {
      $.clock.after(0, () => refreshBoard($))
    }
    const cols = Math.max(30, e.props.bodyColumns ?? 80)
    // Wide enough, the list and the selected ticket side by side, as gh-dash's preview.
    const isSplit = cols >= SPLIT_COLUMNS
    const listCols = isSplit && sectionOf(filter) !== RELEASES_SECTION ? Math.floor(cols * 0.5) : cols
    const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)
    const heading = (s: string) => (
      <Box marginTop={1}>
        <Text weight="bold" dimColor>
          {s}
        </Text>
      </Box>
    )

    const detail = await read($, detailAtom)
    /** The pressed row's ticket, once the ticket pane follows it; until then, loading. */
    const ticketOf = async (key: string) => {
      const followed = await read($, targetAtom)
      const drawn = await read($, snapAtom)
      const { value: ticketStatus } = await $.state.get(statusRef)
      // Only the pressed row's own ticket: once the ticket follows the row, draw it unless the
      // snapshot is still another issue's. With none yet, the ticket view says it's loading, or
      // shows the error and Retry when the fetch failed.
      const isFollowed = !!followed && `${followed.repo}#${followed.number}` === key
      const isShown = isFollowed && (!drawn || `${drawn.repo}#${drawn.number}` === key)
      // Followed but holding another issue's snapshot, with no fetch running: fetch the row's.
      if (!isShown && isFollowed && !ticketStatus?.isLoading && !ticketStatus?.error) {
        $.clock.after(0, () => refresh($))
      }

      return (
        <Box flexDirection="column">
          {/* Side by side the list holds o/c/y; a ticket that replaces it carries them itself. */}
          {isShown ? await ticketView($, e, { keys: !isSplit, columns: isSplit ? cols - listCols - 2 : cols }) : <Text dimColor>Loading {key}…</Text>}
          {/* The error and Retry are the pressed row's only once the ticket follows it. */}
          {!isShown && isFollowed && ticketStatus?.error ? <Text color="error">Couldn't load: {ticketStatus.error}</Text> : null}
          {!isShown && isFollowed && !ticketStatus?.isLoading ? <Button key="retry" label="Retry" onPress={() => refresh($)} /> : null}
        </Box>
      )
    }

    // Narrow, a ticket replaces the list, with Back.
    if (detail && !isSplit) {
      return (
        <Box flexDirection="column">
          <Button key="board-back" label="← Board" onPress={() => closeTicket($)} />
          <Box marginTop={1}>{await ticketOf(detail)}</Box>
        </Box>
      )
    }

    const tabs = sections()
    const section = sectionOf(filter)
    const isBoard = section === BOARD_SECTION
    const isReleases = section === RELEASES_SECTION
    const isStale = !!board && !!board.filter && !sameFilter(board.filter, { ...filter, section })
    // A stale board that is itself a Releases list (another repo picked) is still drawn, as the
    // previous view; a list tab's board is not drawn on Releases at all.
    const isOldReleases = isStale && board?.filter.section === RELEASES_SECTION
    const rows = board?.rows ?? []
    const selected = (await read($, selectedAtom)) ?? (rows[0] ? rowKey(rows[0]) : null)
    const counts = boardCounts(rows)
    const repos = board?.repos ?? cfg.repos
    const short = (repo: string) => (repos.length > 1 || !repos.includes(repo) ? repo.split('/')[1] ?? repo : '')
    const inView = filter.repo ? (board?.milestones ?? []).filter(m => m.repo === filter.repo) : (board?.milestones ?? [])
    const titles = [...new Set(inView.map(m => m.title))]
    const shown = board?.milestone
    const ofShown = inView.filter(m => m.title === shown)
    const due = ofShown.map(m => m.dueOn).filter(Boolean).sort()[0]
    const done = ofShown.reduce((n, m) => n + m.closed, 0)
    const total = ofShown.reduce((n, m) => n + m.closed + m.open, 0)
    const verdict: Record<BoardRow['verdict'], { text: string; color?: 'success' | 'warning' | 'subtle' | 'merged' }> = {
      ready: { text: 'ready to merge', color: 'success' },
      blocked: { text: 'blocked', color: 'warning' },
      pending: { text: 'waiting on GitHub', color: 'subtle' },
      merged: { text: 'merged', color: 'merged' },
      none: { text: '' },
    }
    const v = counts.verdicts
    const age = board ? Math.round((Date.now() - board.fetchedAt) / 60_000) : 0
    const onRow = async (act: (r: BoardRow) => Promise<void>) => {
      const r = await selectedRow($)
      if (r) await act(r)
    }

    if (!tabs.length) {
      return (
        <Box flexDirection="column">
          <Text>Nothing to list yet.</Text>
          <Text dimColor>Set boardOwner (an organisation or user) and boardNumber in /config, or add sections.</Text>
        </Box>
      )
    }

    const list = (
      <Box flexDirection="column">
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {tabs.slice(0, 9).map((t, i) => (
            <Button
              key={`tab:${t}`}
              plain
              hotkey={String(i + 1)}
              variant={t === section ? 'primary' : undefined}
              label={t === section ? `[${t}]` : t}
              onPress={() => setFilter($, { section: t, milestone: '' })}
            />
          ))}
        </Box>
        {!cfg.boardOwner || !cfg.boardNumber ? (
          <Text dimColor>Set boardOwner (an organisation or user) and boardNumber in /config to add the project board.</Text>
        ) : null}
        <Text weight="bold">
          {isReleases ? RELEASES_SECTION : board?.title || section}
          <Text dimColor>
            {' '}
            {isReleases
              ? isStale && !isOldReleases
                ? ''
                : `· ${board?.releases?.length ?? 0} ${board?.releases?.length === 1 ? 'repo' : 'repos'}`
              : `· ${rows.length} ${rows.length === 1 ? 'item' : 'items'}`}
            {status?.isLoading ? ' · loading…' : ''}
          </Text>
        </Text>

        <Box flexDirection="row" flexWrap="wrap" gap={1} marginTop={1}>
          {isReleases ? null : (
            <Input key="search" label="Search" placeholder="words, label:bug, assignee:@me…" value={filter.text} onSubmit={text => setFilter($, { text })} />
          )}
          <Select
            key="repo"
            label="Repo"
            value={filter.repo}
            options={[{ value: '', label: 'All repos' }, ...repos.map(r => ({ value: r, label: r }))]}
            onSelect={repo => setFilter($, { repo, milestone: '' })}
          />
          {isBoard ? (
            <Select
              key="view"
              label="View"
              value={filter.view}
              options={[
                { value: 'recent', label: `Last ${RECENT_DAYS} days` },
                { value: 'milestone', label: 'Milestone' },
                { value: 'all', label: 'All' },
              ]}
              onSelect={view => setFilter($, { view: view === 'milestone' || view === 'all' ? view : 'recent' })}
            />
          ) : null}
          {isBoard && filter.view === 'milestone' && titles.length ? (
            <Select
              key="milestone"
              label="Milestone"
              value={filter.milestone}
              options={[{ value: '', label: 'Current' }, ...titles.map(t => ({ value: t, label: t }))]}
              onSelect={milestone => setFilter($, { milestone })}
            />
          ) : null}
        </Box>

        {isBoard && filter.view === 'milestone' ? (
          shown ? (
            <Text>
              Milestone <Text weight="bold">{shown}</Text>
              <Text dimColor>
                {due ? ` · due ${due.slice(0, 10)}` : ''}
                {total ? ` · ${done}/${total} closed` : ''}
              </Text>
            </Text>
          ) : (
            <Text dimColor>No open milestones in {filter.repo || 'these repos'}.</Text>
          )
        ) : null}

        {isStale ? (
          <Text color="warning">
            {/* Over a list tab's board, Releases draws none of it, so it says only what's happening. */}
            {isReleases && !isOldReleases
              ? status?.error
                ? `Couldn't load the releases (${clip(status.error, listCols - 40)}).`
                : 'Loading the releases…'
              : `${status?.error ? `Couldn't load this view (${clip(status.error, listCols - 40)}): ` : 'Loading this view: '}showing the previous one.`}
          </Text>
        ) : null}

        {isReleases ? (
          <Box flexDirection="column">
            {!isStale && (board?.releases ?? []).length === 0 && !status?.isLoading ? <Text dimColor>No repos to look at.</Text> : null}
            {board?.releasesOmitted ? <Text dimColor>…and {board.releasesOmitted} more repos: pick one from Repo, or narrow the repos setting.</Text> : null}
            {(board?.releases ?? []).map(rel => (
              <Box flexDirection="column" marginTop={1}>
                <Text weight="bold">
                  {rel.repo}
                  <Text dimColor>
                    {' '}
                    → {rel.branch}
                    {rel.since ? ` · since ${rel.since.tag} (${rel.since.date.slice(0, 10)}${rel.since.isRelease ? '' : ', a tag'})` : ' · no release or tag yet'}
                    {rel.error ? '' : ` · ${rel.count}${rel.isTruncated ? '+' : ''} ${rel.count === 1 ? 'PR' : 'PRs'}`}
                  </Text>
                  {rel.next ? <Text color="success"> · next {rel.next}</Text> : null}
                </Text>
                {rel.error ? <Text color="error">Couldn't read it: {rel.error}</Text> : null}
                {!rel.error && rel.count === 0 ? <Text dimColor>Nothing merged since.</Text> : null}
                {rel.groups.map(g => (
                  <Box flexDirection="column">
                    <Text dimColor>
                      {g.name} ({g.prs.length})
                    </Text>
                    {g.prs.map(p => (
                      <Link key={`rel:${rel.repo}#${p.number}`} href={p.url} label={`  #${p.number} ${clip(p.title, Math.max(12, listCols - 10))}`} />
                    ))}
                  </Box>
                ))}
              </Box>
            ))}
          </Box>
        ) : null}

        {isReleases ? null : heading('SNAPSHOT')}
        {!isReleases && rows.length === 0 ? <Text dimColor>Nothing matches.</Text> : null}
        {/* The board's summaries are a list tab's: on Releases they'd be the previous tab's. */}
        {!isReleases && counts.stages.length ? <Text>{counts.stages.map(c => `${c.label} ${c.count}`).join(' · ')}</Text> : null}
        {!isReleases && v.ready + v.blocked + v.pending + v.merged ? (
          <Text>
            PRs: <Text color="success">{v.ready} ready</Text> · <Text color="warning">{v.blocked} blocked</Text> · <Text dimColor>{v.pending} waiting</Text> ·{' '}
            <Text color="merged">{v.merged} merged</Text>
            {v.none ? <Text dimColor> · {v.none} with no PR</Text> : null}
          </Text>
        ) : null}

        {isReleases ? null : heading(`ITEMS${rows.length ? ` (${rows.length})` : ''}`)}
        {(isReleases ? [] : rows.slice(0, 150)).map(r => {
          const name = `${short(r.repo)}#${r.number}${r.isPr ? ' PR' : ''}`
          const tail = `${r.stage}${r.milestone && filter.view !== 'milestone' ? ` · ${r.milestone}` : ''}`
          const isSelected = rowKey(r) === selected

          return (
            <Button key={rowKey(r)} plain onPress={() => select($, rowKey(r)).then(() => openTicket($, r))}>
              {isSelected ? '▸ ' : '  '}
              <Text dimColor={r.state !== 'OPEN'}>{name}</Text> {clip(r.title, Math.max(12, listCols - name.length - tail.length - 24))}{' '}
              <Text dimColor>{tail}</Text>
              {verdict[r.verdict].text ? <Text color={verdict[r.verdict].color}> {verdict[r.verdict].text}</Text> : null}
            </Button>
          )
        })}
        {!isReleases && rows.length > 150 ? <Text dimColor>…and {rows.length - 150} more: narrow the filter.</Text> : null}
        {!isReleases && board?.isTruncated ? <Text dimColor>More items matched than were fetched: narrow the filter.</Text> : null}

        <Box marginTop={1} flexDirection="row" flexWrap="wrap" gap={1}>
          {/* The row keys act on the list's rows, which the Releases tab doesn't have. */}
          {isReleases ? null : <Button key="key-down" plain hotkey="j" label="down" onPress={() => moveSelection($, 1)} />}
          {isReleases ? null : <Button key="key-up" plain hotkey="k" label="up" onPress={() => moveSelection($, -1)} />}
          {isReleases ? null : <Button key="key-open" plain hotkey="o" label="open in browser" onPress={() => onRow(r => openInBrowser($, r.repo, r.number))} />}
          {isReleases ? null : <Button key="key-branch" plain hotkey="c" label="copy branch" onPress={() => onRow(r => (r.branch ? copyText($, r.branch, 'the branch') : Promise.resolve($.ui.toast(`${r.repo}#${r.number} has no PR branch`))))} />}
          {isReleases ? null : <Button key="key-url" plain hotkey="y" label="copy URL" onPress={() => onRow(r => copyText($, urlOf(r), 'the URL'))} />}
          <Button key="board-refresh" plain hotkey="r" label={status?.isLoading ? 'refreshing…' : 'refresh'} onPress={() => refreshBoard($)} />
          {isReleases ? null : <Button key="key-search" plain hotkey="s" label="search" onPress={() => $.ui.focus({ requestId: BOARD, key: 'search' }).then(() => undefined)} />}
        </Box>
        <Text dimColor>
          {isReleases ? '' : 'Enter opens the selected row · '}
          {board && (!isStale || isOldReleases || !isReleases) ? `updated ${age < 1 ? 'just now' : `${age}m ago`}` : ''}
          {status?.error ? ` · ${clip(status.error, listCols - 30)}` : ''}
        </Text>
      </Box>
    )

    // Releases has no rows to open, so no ticket beside it.
    if (!isSplit || isReleases) return list

    return (
      <Box flexDirection="row" gap={2}>
        <Box width={listCols} flexDirection="column">
          {list}
        </Box>
        <Box flexGrow={1} flexDirection="column">
          {detail ? await ticketOf(detail) : <Text dimColor>Select a row (j/k, Enter) to see its ticket here.</Text>}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => ticketView($, e))

}
