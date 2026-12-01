---
name: grill-me
description: Work through the open decision tree for a newly raised feature or change of direction before any plan or code is written. Surfaces only the questions that are genuinely open (not ones already settled by the project's docs and conventions), resolves them with the user in rounds of focused questions, then records the outcome. Use when the user raises a new feature idea or a significant change of direction, or asks to "grill" a topic.
---

# grill-me

Settle what's actually undecided about a piece of work, deliberately, instead of letting those choices be made silently during implementation.

## When to run this

- The user raises a new feature or concept, or a meaningfully different direction on an existing one.
- The user asks: "grill me on this", "let's grill this", or invokes the skill.
- Not for small, unambiguous asks (a copy change, a one-line fix). This is for work with a real decision tree.

## Step 1: Learn the terrain before asking anything

Don't open with questions. Work out what's already decided:

- **The project's decision records**, if it keeps any: a decision log (e.g. `docs/grill-me-log.md`), Architecture Decision Records (e.g. `docs/decisions/`), roadmap or planning docs. If this topic, or an adjacent one, was already grilled, read that first. Don't re-run a session that already happened or re-ask a question it answered. If it was raised but never grilled, start from its notes.
- **The project's conventions:** `CLAUDE.md`, `AGENTS.md`, `.claude/rules/`, the README, and any architecture docs. Note what they already imply for this feature. Those are not open questions; apply them.
- **The code**, if the feature touches something that already exists.

## Step 2: Build the decision list

Write down (privately) what's genuinely open. Raise only the categories that apply:

- **Scope:** what's in and out of this pass? Is there an obvious follow-on that should be deliberately deferred rather than silently bundled in?
- **Data and domain model:** new fields, new entities or extending existing ones, ownership (composition) versus an independent entity with a reference.
- **Business fit:** does it touch tenancy, permissions, pricing, billing, privacy or data protection? Say so even when the answer is "no interaction".
- **UI/UX:** when there's more than one reasonable way to present something, that's a decision, not an implementation detail.
- **Edge cases and failure modes:** empty states, the first record of its kind, concurrent edits, permission denied, partial failure.
- **Naming:** does it introduce a term that clashes with an existing one?
- **Migration and compatibility:** does existing data need to move? Does anything depend on the old shape?
- **Security:** who can reach it, and what stops the wrong person?

## Step 3: Ask in rounds, not all at once

- Batch related questions (up to about four at a time), using a multiple-choice question tool when available.
- Put your recommendation first, labelled "(Recommended)", with a one-line reason.
- Keep options distinct and mutually exclusive. No strawmen.
- Ask open-ended questions (such as naming) in plain prose.

After each round, check whether the answers opened new questions; they often do. Run another round if so. Stop when a round raises nothing new, or the user says they're done.

## Step 4: Ask how to record the outcome

Once the tree is clear, ask the user which record fits the size of the work:

- **A ticket (or a stack of tickets):** use **plan-ticket**, which takes this session's decisions as its starting point. For work that's ready to build.
- **A planning doc:** decisions, ordered chunks of work, and acceptance criteria written as Gherkin scenarios (Given/When/Then) that can become real tests. For work spanning several sessions or components.
- **An Architecture Decision Record**, if the project keeps them and the outcome is an architectural decision.
- **A lighter note:** a memory entry, or just a summary in the conversation.

Don't assume; the user knows how big the work really is.

## Step 5: Write it up

Write the chosen record before considering the job done:

- **Planning doc:** follow the project's existing format and location. Write acceptance criteria as real scenarios, not prose bullets.
- **ADR:** follow the project's template and numbering; add it to the index.
- **Inline summary:** a short recap is enough.

For a ticket, hand over to **plan-ticket** with the decisions made here; it runs **threat-model** and **privacy-review** where the work needs them. For an architectural decision, see **record-adr**.

Whatever the format, **also update the project's decision log, if it has one**: the topic, date, status (shipped, grilled and scoped, deferred), a link to the record, and notes on dependencies and what's still open. Add any new questions the session raised but left for later as their own "raised, not yet grilled" entries.

## What this skill is not

- Not a substitute for building anything: it produces a decision record, not code.
- Not a fixed questionnaire: Step 2's categories are prompts, not a script.
- Not a one-shot form: decision trees branch, and the second-round questions are often the important ones.
