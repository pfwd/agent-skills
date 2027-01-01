# issue-factory

A Claude Code pane that follows the GitHub issue you're working on and shows how far it has got, from ticket to merge, beside the chat.

- **Stage:** ticket ready (acceptance criteria, and no hold marker in the title), branch or worktree, tests and build, draft PR, independent review of the PR's head, marked ready, worktree released, merged, follow-up (issue closed, project status done). Each step is done, current, a warning or still to do, with a note such as "new commits since the last review" or "merged but the issue is still open".
- **Merge:** a verdict and its checklist: out of draft, a passed independent review of the head, CI checks (naming the failing ones), no conflicts, up to date with the base, branch protection satisfied and any required approvals given, review threads resolved, a Testing section in the PR, the PR below merged when it's stacked, no open blocking issues.
- **CI:** every check on the PR's head with its state, how long it ran and a link to its run. For a failed GitHub Actions job, **show log** fetches the last 30 lines of its failed steps (`gh run view --job <id> --log-failed`) into the ticket; a log is fetched once and kept for that job.
- **Open questions:** a hold marker in the title (see Settings), missing acceptance criteria, items under an "Open questions" heading, unchecked `- [ ]` tasks, TBD and TODO lines, and unresolved PR review threads.
- **Dependencies:** blocked by and blocking (GitHub's issue dependencies), parent and sub-issues, the PR stack below and above, and the issues a "Dependencies" section names, each with its state.

- **Dashboard** (`/factory board`): tabs for a GitHub Projects board and for saved searches across any repo, in the manner of gh-dash. Every issue and PR, each with its current stage and merge verdict, under a snapshot that counts them by stage and by verdict. Search, a repo drop-down and a view (the last 14 days, a milestone, or all) narrow it; pressing a row shows its ticket in the dashboard (← Board goes back) and pins the ticket pane to it.

It reads the issue and PR with `gh`, and works with the issue forms and lifecycle the [skills in this repo](../../README.md) describe (`plan-ticket`, `grill-me`, `independent-review`, `stacks-and-worktrees`), but needs none of them.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install issue-factory --marketplace pfwd/agent-skills
```

Answer `y` to add the marketplace, then pick a scope. From a shell: `claude plugin install issue-factory --marketplace pfwd/agent-skills`.

It needs the GitHub CLI signed in (`gh auth login`) with the `repo` scope, plus `project` (`gh auth refresh -s project`) to show the project board's fields.

## Use

- `/factory` opens the pane. It follows the issue of the feature branch the session works in: a branch named `<issue>-short-description`, in the session's folder or in any folder a command runs `git -C`, `cd` or `pushd` into or a file is edited in.
- `/factory owner/repo#42`, `/factory 42` (in the current repo), or an issue or PR URL pins an issue. `/factory auto` goes back to following the branch.
- A subagent briefed with the [independent-review](../../skills/independent-review/SKILL.md) brief on the PR's head commit records a review of that commit when it reports back. A report whose Findings say "No findings" passes; one with findings shows as raised findings to triage until you confirm it.
- `/factory reviewed [sha]`, or the pane's button, records that the head the pane shows (or that commit) has been reviewed and its findings triaged. While the pane shows no PR, it needs the commit named. Reviews are kept on your machine, not on GitHub.
- `/factory board` opens the dashboard. Its views:
  - **Last 14 days** (the default): open items, plus those closed in the last 14 days.
  - **Milestone**: the items in a milestone, with its due date and progress. It starts on the current milestone (the open one due soonest) and a drop-down picks another.
  - **All**: everything on the board, up to 200 items a view.

  The search box takes GitHub's project filter syntax (words, `label:bug`, `assignee:@me`). A PR that closes an issue on the board folds into that issue's row; one that closes no issue is a row of its own, and shows the PR's own ticket. The dashboard refreshes every five minutes while open.
- **Releases**, the last tab (with `repos` or a board set): for each repo, the PRs merged into its release branch since its latest release (the highest published version, drafts and prereleases left out; or the highest tag, when it has no releases), grouped by label, with the next version suggested from the tag: a major bump for a `majorLabels` label, minor for a `minorLabels` one, otherwise a patch.
- The dashboard's tabs: **Board** (when `boardOwner` and `boardNumber` are set), then the `sections` searches, by default **My PRs**, **Needs my review**, **Involved** and **Assigned**. A search reaches any repo the signed-in account can read, narrowed by `repos` when that's set.
- At 120 columns and wider the dashboard draws the list and the selected row's ticket side by side; narrower, the ticket replaces the list, with ← Board.
- Keys, while the pane holds the keyboard: `j` and `k` move the selection, Enter opens its ticket (beside the list when it's wide, in its place otherwise), `o` opens it in the browser, `c` copies its PR's branch, `y` copies its URL, `r` refreshes, `s` goes to the search box, and `1` to `9` switch tabs. The ticket pane has `o`, `c` and `y` too. None of them writes to GitHub.
- `/factory refresh` reloads. The pane also refreshes every two minutes, and a few seconds after `gh pr`, `gh issue`, `gh stack`, `gh project` and `git push` commands.

## Settings

Set them in `/config`. They're stored in settings under `pluginConfigs["issue-factory@agent-skills"].options` for the installed plugin (`pluginConfigs["issue-factory"].options`, or `pluginConfigs["issue-factory@inline"].options`, when it's loaded with `--plugin-dir`):

| Setting | Default | What it does |
|---|---|---|
| `trunks` | `main,master,develop` | Branches a PR normally targets. A PR into any other branch counts as stacked. |
| `statusField` | `Status` | The GitHub Projects field holding the issue's status. |
| `todoStatus` | `Todo` | The status before work starts: the pane warns when work has started but it still says this. |
| `doneStatus` | `Done` | The status an issue should have once its PR has merged. |
| `extraField` | empty | Another single-select project field to show, such as an iteration or milestone. |
| `boardOwner` | empty | The organisation or user owning the board the dashboard lists. |
| `boardNumber` | empty | That board's number, as in its URL. |
| `repos` | empty | Repos (`owner/name`, comma-separated) the dashboard offers and lists; empty, every repo on the board. |
| `sections` | the four above | The dashboard's search tabs, as `Name=query` pairs separated by `;`, e.g. `Bugs=is:issue is:open label:bug`. |
| `releaseBranch` | empty | The branch the Releases tab compares; empty, each repo's default branch. |
| `releaseGroups` | Features, Fixes, Maintenance | Label groups for the Releases tab, as `Name=label,label` pairs separated by `;`. |
| `majorLabels` | `breaking,breaking-change` | Labels that make the next version a major bump. |
| `minorLabels` | `feature,enhancement` | Labels that make it a minor bump. |
| `holdMarkers` | empty | Title markers, comma-separated, meaning the issue has decisions to settle before planning (for example `[Needs decision]`). |
| `worktreeGlob` | empty | A glob, relative to the session's folder, matching the git worktrees feature work happens in (for example `worktrees/*`). Shows which one holds the branch and whether it's released; empty skips that stage. |

## Develop

```sh
claude plugin validate plugins/issue-factory
claude plugin test plugins/issue-factory
claude --plugin-dir plugins/issue-factory   # a session with the working copy loaded
```
