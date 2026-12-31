# issue-factory

A Claude Code pane that follows the GitHub issue you're working on and shows how far it has got, from ticket to merge, beside the chat.

- **Stage:** ticket ready (acceptance criteria, not waiting on a grill), branch or worktree, tests and build, draft PR, independent review of the PR's head, marked ready, worktree released, merged, follow-up (issue closed, project status done). Each step is done, current, a warning or still to do, with a note such as "new commits since the last review" or "merged but the issue is still open".
- **Merge:** a verdict and its checklist: out of draft, an independent review that covers the head, CI checks (naming the failing ones), no conflicts, up to date with the base, review threads resolved, a Testing section in the PR, the PR below merged when it's stacked, no open blocking issues.
- **Open questions:** a `[Needs grilling]` title, missing acceptance criteria, items under an "Open questions" heading, unchecked `- [ ]` tasks, TBD and TODO lines, and unresolved PR review threads.
- **Dependencies:** blocked by and blocking (GitHub's issue dependencies), parent and sub-issues, the PR stack below and above, and the issues a "Dependencies" section names, each with its state.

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
- `/factory reviewed [sha]` records an independent review of the PR's head (or of that commit). A review subagent whose prompt names the PR's head commit records it by itself. Reviews are kept on your machine, not on GitHub.
- `/factory refresh` reloads. The pane also refreshes every two minutes, and a few seconds after `gh pr`, `gh issue`, `gh stack`, `gh project` and `git push` commands.

## Settings

Set them in `/config`, or under `pluginConfigs.issue-factory` in settings:

| Setting | Default | What it does |
|---|---|---|
| `trunks` | `main,master,develop` | Branches a PR normally targets. A PR into any other branch counts as stacked. |
| `statusField` | `Status` | The GitHub Projects field holding the issue's status. |
| `todoStatus` | `Todo` | The status before work starts: the pane warns when work has started but it still says this. |
| `doneStatus` | `Done` | The status an issue should have once its PR has merged. |
| `extraField` | empty | Another single-select project field to show, such as an iteration or milestone. |
| `worktreeGlob` | empty | A glob, relative to the session's folder, matching the git worktrees feature work happens in (for example `worktrees/*`). Shows which one holds the branch and whether it's released; empty skips that stage. |

## Develop

```sh
claude plugin validate plugins/issue-factory
claude plugin test plugins/issue-factory
claude --plugin-dir plugins/issue-factory   # a session with the working copy loaded
```
