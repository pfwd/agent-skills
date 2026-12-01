---
name: plan-ticket
description: Turn an idea, feature request or bug into a ticket that's ready to build and to test - context, scope and out of scope, Gherkin acceptance criteria, testing steps, security and privacy notes, dependencies - and split it into stacked tickets when it's too big for one reviewable change. Starts from grill-me when decisions are still open, and runs threat-model and privacy-review when the work calls for them. Use when the user asks to "plan", "write up", "ticket" or "file an issue for" something, or before starting work that has no ticket yet.
---

# plan-ticket

A good ticket lets someone who wasn't in the conversation build the change, and lets a reviewer (or **independent-review**) check it against the acceptance criteria alone. Planning comes first; filing is the last step.

## 1. Settle the decisions first

Read the request, the project's conventions (`CLAUDE.md`, `AGENTS.md`, rules, README), its roadmap and decision records, and the code it touches. Then:

- **If real decisions are still open** (scope, data model, UX, behaviour at the edges), run **grill-me** before writing anything. A ticket that hides an undecided question gets decided silently by whoever builds it.
- If a decision is architectural, record it with **record-adr** and link the ADR from the ticket.
- If it's a bug: reproduce it (or say why you couldn't), and find the cause or the likely area.

## 2. Check what the work touches

Run these as part of planning, and fold what they find into the ticket:

- **threat-model** when the work adds or changes an entry point (route, API operation, form, webhook, command), authentication or authorisation, roles or permissions, multi-tenant or per-user data access, file handling, payments or secrets.
- **privacy-review** when it collects, stores, shows, shares, exports or deletes personal data, especially special-category data such as health.

Skip them, and say so in one line, when the work plainly touches none of this.

## 3. Size it

If it's more than one reviewable PR, split it into ordered tickets (foundation first, each one buildable and testable on its own), one PR each, planned as a stack; see **stacks-and-worktrees**. A parent ticket lists the parts.

## 4. Write the ticket

~~~markdown
<One or two sentences: what and why, linking the roadmap section, ADR or parent ticket.>

## Scope
- <What this change does, concretely.>

## Out of scope
- <What it deliberately doesn't do, and where that lives instead.>

## Acceptance criteria
```gherkin
Feature: <name>

  Scenario: <the main behaviour>
    Given ...
    When ...
    Then ...

  Scenario: <each edge case, permission denied, other tenant's or user's data, invalid input>
```

## Testing steps
<How to check it by hand, and which automated suites must pass.>

## Security and privacy
<What threat-model and privacy-review found: controls to build, negative scenarios added above, open questions. Or "No new entry points or personal data.">

## Dependencies
<Tickets or decisions this needs first; what it blocks.>
~~~

- Write scenarios that can become real tests (see **testing**): concrete values, observable outcomes, one behaviour each. Include the negative scenarios the threat model produced.
- Use the project's terms (its glossary, if it has one).

## 5. File it

- Show the user the ticket (or tickets) before filing, unless they've already asked you to file.
- Follow the project's conventions: which repo, labels, project board and its fields, parent and sub-issue links, branch naming.
- Report the ticket numbers and links.
