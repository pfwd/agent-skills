import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Ref, Snapshot, Target } from '../types'
import { fetchSnapshot, issueForPr, repoOfDir, targetFromDir } from './github'
import type { Run } from './github'
import { configFrom, dirsIn, globPattern, mergeChecks, openQuestions, parseRef, stages, statusLine } from './model'
import type { Config, StageState } from './model'

const PANE = 'issue-factory'
const TITLE = 'Issue factory'
const POLL_MS = 120_000

// Change a tag when that value's fields change: it declines what an earlier version stored.
const targetAtom = atom({ plugin: 'issue-factory', key: 'target' } as const, null, { shape: 'target-1' })
const snapAtom = atom({ plugin: 'issue-factory', key: 'snapshot' } as const, null, { shape: 'snapshot-1' })
const statusRef = { plugin: 'issue-factory', key: 'status' } as const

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
  inFlight = (async () => {
    try {
      // Fetch until the issue fetched is still the one followed, so a switch mid-fetch never shows the old issue.
      for (let round = 0; round < 3; round++) {
        // Reviews this copy records after this point may be newer than the store read below.
        const startedAt = seq
        const target = await currentTarget($)
        if (!target) return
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
        await writeSnap($, () => snap)
        await setStatus($, false)
        $.ui.status(statusLine(snap, target, cfg))

        return
      }
      await setStatus($, false)
    } catch (err) {
      await setStatus($, false, err instanceof Error ? err.message : String(err))
    } finally {
      inFlight = undefined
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
  const previous = recorded.get(key)
  recorded.set(key, entry)
  try {
    await $.store.set(key, review)
  } catch (err) {
    // Not saved: it must not stand over the store. Put back what it replaced, unless a newer
    // record has replaced it since, and redraw once any refresh that saw it has finished.
    if (recorded.get(key) === entry) {
      if (previous) recorded.set(key, previous)
      else recorded.delete(key)
    }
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

export const register: Register = (on, options) => {
  cfg = configFrom(options)
  const worktrees = globPattern(cfg.worktreeGlob)

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'factory',
      description: 'Issue factory pane: /factory [owner/repo#n | URL | n | auto | refresh | reviewed]',
      argumentHint: '[owner/repo#n | auto | refresh | reviewed]',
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

    return started
  })

  on('command.run', { command: 'factory' }, async ($, e) => {
    const arg = e.args.trim()
    const cwd = await $.session.cwd()
    const run = runner($)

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
        if (!issue) return { text: `${ref.repo}#${ref.number} doesn't close an issue, and its branch names none.` }
        next = issue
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

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const target = await read($, targetAtom)
    const snap = await read($, snapAtom)
    const { value: status } = await $.state.get(statusRef)
    const cols = Math.max(20, e.props.bodyColumns ?? 60)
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
      snap.state.toLowerCase(),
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
        <Text dimColor>
          Updated {ageText}
          {status?.error ? ` · last refresh failed: ${clip(status.error, cols - 30)}` : ''}
        </Text>
      </Box>
    )
  })
}
