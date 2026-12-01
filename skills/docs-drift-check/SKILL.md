---
name: docs-drift-check
description: Find where a project's documentation no longer matches its code - READMEs, docs folders, ADRs, CLAUDE.md or AGENTS.md, rules and agent skills - by checking every concrete claim (paths, commands, scripts, environment variables, class and file names, endpoints, versions, links) against the code, then fix what's stale or flag it. Use after a refactor, move or rename, before a release, when asked to "check the docs are up to date", or periodically.
---

# docs-drift-check

Documentation drifts quietly, and stale instructions are worse than none: people and agents follow them. Check claims, not prose quality.

## 1. Collect the docs

`README.md` files, `docs/`, ADRs, `CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, agent skills (`.agents/skills`, `.claude/skills`), `CONTRIBUTING.md`, the `description` of scripts in `composer.json`/`package.json`/`Makefile`, and comments in config files that explain how to run things. Scope to what the user named, or to what a recent change touched.

## 2. Extract checkable claims

- **Paths and files:** `src/Foo/Bar.php`, `infra/stack/compose.yaml`, relative links.
- **Commands:** `make ...`, `composer ...`, `npm run ...`, `bin/console ...` and their arguments.
- **Names:** classes, methods, services, routes and endpoints, database tables, environment variables, config keys.
- **Versions and facts:** runtime versions, package versions, ports, URLs, counts ("four apps").
- **Links:** relative links and heading anchors.

## 3. Verify each one

- Paths and names: does it exist (`ls`, `git ls-files`, search)? Was it renamed (`git log --follow`, search for the basename)?
- Commands: does the target or script exist? Run safe ones (`--help`, `-n` dry runs, `list`); don't run anything that changes data or deploys.
- Environment variables and config keys: are they read anywhere, and defined in the example env file?
- Versions: compare with `composer.json`, `package.json`, Dockerfiles, CI.
- Links: does the file exist, and does a heading produce that anchor?
- Behaviour claims ("returns 409 when..."): check the code path, or a test that proves it.

## 4. Fix or flag

- Fix straightforward drift directly (a moved path, a renamed command), following the project's markdown conventions.
- Flag anything where the code might be what's wrong, or where the right wording is a decision, rather than guessing.
- **Never edit an accepted ADR's decision** to match the code: if the code now contradicts an ADR, that's either a bug or a new decision (see **record-adr**).
- Report: what was checked, what was fixed, and what's flagged, with file and line.
