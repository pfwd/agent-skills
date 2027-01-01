# agent-skills

Generic skills for AI coding agents, for PHP and React projects. Each skill is a folder with a `SKILL.md` (YAML front matter with `name` and `description`, then the instructions), in the agent-neutral `skills/<name>/SKILL.md` layout.

| Skill | What it does |
|---|---|
| [grill-me](skills/grill-me/SKILL.md) | Works through the open decisions of a new feature or change of direction, in rounds of focused questions, before any plan or code is written. Hands over to plan-ticket. |
| [independent-review](skills/independent-review/SKILL.md) | Reviews a pull request, stack or branch with a fresh agent that sees only the diff, the repo and the issue's acceptance criteria, then verifies and triages every finding. |
| [security-audit](skills/security-audit/SKILL.md) | A whole-feature or whole-project security audit of a PHP (Symfony, Laravel, WordPress) or React codebase, written up as a local markdown report. |
| [testing](skills/testing/SKILL.md) | Decides what to test at which level, turns acceptance criteria into PHPUnit, React and Playwright tests, and proves each test can fail. |
| [verify-change](skills/verify-change/SKILL.md) | Checks a change really works before calling it done, and reports honestly what was and wasn't verified. |
| [stacks-and-worktrees](skills/stacks-and-worktrees/SKILL.md) | Splits a large change into stacked PRs, keeps the stack rebased, merges it bottom up, and uses git worktrees for parallel work. |
| [record-adr](skills/record-adr/SKILL.md) | Records an architectural decision as an ADR in the project's own format, and supersedes old ones when a decision changes. |
| [plan-ticket](skills/plan-ticket/SKILL.md) | Turns an idea or bug into a ticket ready to build and test, with Gherkin acceptance criteria. Starts from grill-me when decisions are open; runs threat-model and privacy-review when needed. |
| [threat-model](skills/threat-model/SKILL.md) | Before building: assets, actors, entry points and STRIDE threats, turned into controls and negative acceptance scenarios. |
| [privacy-review](skills/privacy-review/SKILL.md) | For personal or health data: purpose, lawful basis, minimisation, access, retention, rights, processors, and whether a DPIA is needed. |
| [dependency-check](skills/dependency-check/SKILL.md) | Audits Composer and npm packages, container images and CI actions for vulnerabilities, outdated or abandoned packages, licences and pinning, and ranks what to do. |
| [dependency-upgrade](skills/dependency-upgrade/SKILL.md) | Upgrades packages or a framework one verified step at a time: changelogs, deprecations first, recipes, runtime version floors. |
| [docs-drift-check](skills/docs-drift-check/SKILL.md) | Checks every concrete claim in READMEs, docs, ADRs and agent skills against the code, then fixes or flags what's stale. |
| [tech-debt-triage](skills/tech-debt-triage/SKILL.md) | Gathers TODOs, baselines, skipped tests, deprecations and follow-ups, ranks them by risk and cost, and proposes fix, file or accept. |

## Plugins

Claude Code plugins, listed in this repo's [marketplace](.claude-plugin/marketplace.json). Install one at the prompt of a terminal session with `/plugin install <name> --marketplace pfwd/agent-skills`.

| Plugin | What it does |
|---|---|
| [issue-factory](plugins/issue-factory/README.md) | A pane beside the chat that follows the GitHub issue you're working on: its stage from ticket to merge, open questions, dependencies and a merge checklist. |

## Using them in a project

The skills are meant to be pinned, not tracked live, so a change here can't silently change how a project's agents work.

1. Add this repo as a submodule at `.agents/shared`:

   ```sh
   git submodule add https://github.com/pfwd/agent-skills.git .agents/shared
   ```

2. Put the project's own skills in `.agents/skills/<name>/SKILL.md`, and each submodule's own skills in its `.agents/skills/`.

3. Link them all into `.claude/skills` (for Claude Code) at the start of every session, with a `SessionStart` hook in `.claude/settings.json`:

   ```json
   {
     "hooks": {
       "SessionStart": [
         { "hooks": [ { "type": "command", "command": "bash \"${CLAUDE_PROJECT_DIR:-.}/.agents/shared/scripts/link-claude-skills.sh\"" } ] }
       ]
     }
   }
   ```

   Add `/.claude/skills/` to `.gitignore`: it only holds the generated links.

[scripts/link-claude-skills.sh](scripts/link-claude-skills.sh) links, in order of precedence (lowest first):

- `.agents/shared/skills/<name>` as `<name>`;
- `.agents/skills/<name>` as `<name>`, replacing a shared skill of the same name, with a warning;
- `<submodule>/.agents/skills/<name>` as `<submodule>-<name>`, unless the name already starts with `<submodule>-`.

It removes links whose source has gone, never touches a real folder in `.claude/skills`, and prints nothing unless something needs attention (a `SessionStart` hook's output is shown to the agent).

To take a newer version of the skills: `git -C .agents/shared pull origin main`, then commit the submodule bump.

## Project conventions

The skills are deliberately generic. Where a project has its own conventions (how issues and branches are named, which repos may be touched, how tests run, where decisions are recorded), the skills tell the agent to read them from the project's `CLAUDE.md`, `AGENTS.md`, `.claude/rules/` and README, rather than baking them in here.

## Licence

[MIT](LICENSE)
