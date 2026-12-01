---
name: record-adr
description: Record an architectural decision as an Architecture Decision Record - in the project's own ADR folder, template and numbering, with context, decision and consequences, linked to the discussion that produced it, and superseding an earlier record when a decision changes. Use when a significant technical decision has been made (after a grill-me session, a design discussion or a spike), when asked to "write an ADR" or "record this decision", or when changing course on an earlier one.
---

# record-adr

An ADR captures *why* the system is the way it is, at the moment the decision was made. It's short, dated, and never rewritten once accepted.

## When a decision deserves one

Write an ADR when a decision is hard to reverse or shapes other work: a framework, language or hosting choice; a data model or storage approach; a security or isolation mechanism; an integration contract between services; a repository or deployment structure; dropping or replacing something significant. Skip it for choices that are easy to change and local to one file.

## 1. Find the project's format

Look for an existing folder (`docs/decisions/`, `docs/adr/`, `doc/architecture/decisions/`), its index and template. Follow them exactly. If the project has none, ask whether to start one; if yes, create the folder with an index, a template and `0001-record-architecture-decisions.md`.

## 2. Check what already exists

- Read the index. Is this decision already recorded, or does it change an earlier one?
- Find where the decision was actually discussed: a decision log, roadmap section, issue, PR or grill-me session. The ADR links there for the detail.

## 3. Write it

Use the next free number and a short imperative title: `0008-use-postgres-row-level-security-for-tenant-isolation.md`.

- **Status:** Proposed (still under discussion) or Accepted (decided).
- **Date:** when the decision was made, not when it was written up (they differ for backfilled records).
- **Context:** the forces at play: the problem, the constraints, why a decision was needed now. Neutral, no advocacy.
- **Decision:** "We will ...", stated plainly, with enough specifics to act on.
- **Consequences:** what gets easier, what gets harder, follow-up work, risks, and what would make us revisit it.
- **Alternatives considered**, briefly, if the template has a place for them and they were real options.

Keep it to a page. Detail belongs in the linked docs.

## 4. Changing course

Never edit an accepted record's decision. Write a new record that explains the change, and set the old one's status to "Superseded by NNNN" (that status line is the only edit to the old record). Fixing a typo or a broken link is fine.

## 5. Wire it in

- Add the record to the index.
- Link it from where the decision was discussed (the decision log row, the roadmap section, the PR description), so readers can find it from either side.
- Commit it with the change it describes, or on its own if the project prefers.
