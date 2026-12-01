---
name: tech-debt-triage
description: Gather a project's known technical debt - TODO and FIXME comments, static-analysis baselines and ignores, skipped or manual tests, suppressed lint, deprecation warnings, outdated dependencies, documented known risks and open follow-up issues - rank it by risk and cost, and propose for each whether to fix now, file a ticket, or accept and record why. Use when asked to review or prioritise tech debt, plan a clean-up, or before a release or a big new phase of work.
---

# tech-debt-triage

The aim is a short, ranked list someone can act on, not an inventory of every TODO.

## 1. Gather

Search the project's own code (not `vendor/` or `node_modules/`):

- `TODO`, `FIXME`, `HACK`, `XXX` comments, with their age (`git blame`).
- Static-analysis baselines and ignores: `phpstan-baseline.neon`, `@phpstan-ignore`, `@psalm-suppress`, `// @ts-ignore`, `eslint-disable`, `phpcs:ignore`.
- Skipped, incomplete or manual tests: `markTestSkipped`, `markTestIncomplete`, `.skip`, `.todo`, `@manual` scenarios; and important code with no tests at all.
- Deprecation warnings from the test run and the framework's logs.
- Dependency state, from **dependency-check**.
- Documented debt: "known risks" sections, roadmap "still open" lists, ADR consequences marked as follow-up.
- Open issues labelled as follow-ups, bugs or tech debt (following the project's labels).

## 2. Assess each item

- **Risk:** what goes wrong if it stays? Security or data-integrity exposure ranks highest; then things that block planned work or a coming upgrade; then developer friction.
- **Cost:** a rough size (small, medium, large) and whether it needs a decision first.
- **Trend:** is it getting worse (copied patterns, a growing baseline), or stable?

Merge duplicates: ten TODOs about the same missing abstraction are one item.

## 3. Recommend

| Item | Where | Risk | Cost | Recommendation |
|---|---|---|---|---|

- **Fix now:** high risk and small cost, or blocking upcoming work.
- **File a ticket:** worth doing but not now; write it with **plan-ticket** and the project's conventions.
- **Accept:** low risk or not worth the cost. Say why, and record it where the project keeps such decisions (a known-risks section, a baseline comment, or an ADR if it's architectural), so it isn't triaged again next time.

## 4. Report

The top items first, with the recommendation for each, then a short note of what was gathered but deliberately left out. Don't file tickets or change code without the user's go-ahead.
