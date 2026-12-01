---
name: stacks-and-worktrees
description: Split a large change into a stack of small pull requests that build on each other, keep the stack rebased as lower PRs change, get it merged bottom up, and work on several branches at once with git worktrees. Covers GitHub stacked PRs with the gh-stack extension and plain git. Use when a change is too big for one reviewable PR, when asked to "stack" PRs, when a fix lands in a lower PR of a stack, or when parallel work needs separate checkouts.
---

# stacks-and-worktrees

## Stacked pull requests

A stack is a chain of branches, each a pull request into the branch below it: `main ← A ← B ← C`. Each PR shows only its own change, so a reviewer reads one small piece at a time.

### Plan the stack

- Split by **reviewable concept**, in dependency order: foundation first (schema, domain), then behaviour, then the UI or API surface. Each PR should build, pass its tests and make sense on its own.
- Give each PR its own ticket (with acceptance criteria) if the project works that way; see **plan-ticket**.
- Aim for PRs a reviewer can read in one sitting.

### Create it

With the GitHub CLI's `gh stack` extension (check it's installed: `gh stack --help`):

```sh
gh stack init                   # start a stack on the default branch (or: gh stack init a b c)
# commit, then add the next layer
gh stack add part-2
gh stack submit                 # push every branch and open/update the PRs
gh stack link 12 13 14          # or: link existing PRs/branches into a stack, bottom to top
```

**Stacking onto a branch other than the default** (PRs go into `develop`, but the repo's default is `main`): pass `--base develop` to `gh stack link` (check `gh stack init --help` for the equivalent). Without it the bottom PR is retargeted at the default branch, and GitHub won't change a stacked PR's base. To recover: `gh stack unstack <stack number>`, set the bottom PR's base back (`gh pr edit <n> --base develop`), then link again with `--base`.

With plain git: create each branch from the one below, and open each PR with `--base <branch below>`.

### Change a lower PR

1. Commit the fix on the lower branch.
2. Rebase the branches above onto it: `gh stack rebase`, or by hand for each branch above, bottom to top: `git rebase --onto <new lower tip> <old lower tip> <branch>`. Plain `git rebase <lower>` replays the old lower commits too.
3. Re-run the checks on every affected branch (a shared test database may hold a later branch's schema; reset it per branch).
4. Push with `git push --force-with-lease` (it refuses if someone else pushed meanwhile). Force-pushing shared branches may need the user's approval.

**Gotcha:** if commit subjects start with `#` (e.g. `#42 Fix ...`), git treats them as comment lines during an interactive or edited rebase or amend and drops them. Use `git -c core.commentChar=';' rebase ...` and `--cleanup=verbatim` on amends.

### Merge it

- **Bottom up.** Merging a stacked PR merges it into the branch below, not the default branch. Merging only the top PR leaves its changes stranded on a feature branch. `gh stack merge` merges the whole stack in order.
- Issues close automatically only when a PR merges into the default branch; close the others by hand.
- Afterwards delete the merged branches, after checking each is an ancestor of the default branch (`git merge-base --is-ancestor`).
- Merging is the user's call unless they've said otherwise.

## Git worktrees

A worktree is a second checkout of the same repo in another folder, on another branch, sharing one `.git`. Use one to work on (or test) a branch without stashing or switching the main checkout.

```sh
git worktree add ../myrepo-42-fix -b 42-fix origin/develop   # new branch in a new folder
git worktree add ../myrepo-review origin/feature-x           # check out an existing branch to review it
git worktree list
git worktree remove ../myrepo-42-fix                         # when done (after merging or abandoning)
git worktree prune
```

- **Dependencies aren't shared:** each worktree needs its own `composer install` / `npm ci`, and its own caches and `.env.local`.
- **Running services clash:** two copies of a Docker Compose stack fight over ports, container names and volumes. Give each its own `COMPOSE_PROJECT_NAME` and ports, or only run tests (not the full stack) in the extra worktree.
- **Submodules** must be initialised in each worktree (`git submodule update --init`).
- A branch can be checked out in only one worktree at a time.
- Some agents can create an isolated worktree for a subagent; prefer that for parallel agent work so agents never edit the same checkout.
