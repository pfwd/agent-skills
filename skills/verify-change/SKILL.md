---
name: verify-change
description: Check that a change really works before saying it's done - static checks and the full test suite on the real target runtime, proof that the new tests fail without the change, the change exercised in the running app, the read path as well as the write path, other callers, and an honest report of what was and wasn't verified. Use before claiming a task is complete, before pushing or opening a PR, and when asked to "verify" or "double-check" a change.
---

# verify-change

"It should work" is not verification. Before saying a change is done, collect evidence, and report exactly what the evidence covers.

## 1. The project's own checks, all of them

- Run the full quality gate the project defines (its README, `CLAUDE.md`, `Makefile` or `composer`/`npm` scripts): static analysis, lint, formatting, refactoring checks, type checks, the whole test suite. Not just the files you touched.
- **On the real target runtime.** Static analysis on a newer local version doesn't catch syntax or APIs the production version lacks. If the project runs PHP 8.3 or Node 20 in production, run the checks there (a container is usually provided).
- Fix what's flagged rather than suppressing it. If something must be deferred, use the tool's baseline mechanism so it stays visible, and say so.

## 2. Prove the tests test something

For each new or changed test, temporarily revert the fix (or remove the check) and confirm the test fails, then restore. Mention that you did.

## 3. Exercise the behaviour

- Run the app and use the feature the way its user would (the browser, the API with a real token, the CLI command), including at least one failure path.
- Check **both directions** of data: what a save writes, and that reading it back (a list, a detail page, an edit form, an export) still works, including for records created before this change or left incomplete.
- Look for **other callers** of anything whose behaviour, signature or data shape changed, and for config, migrations or docs that must change with it.
- For migrations: run them on data that resembles production (existing rows), and check the rollback if the project relies on one.

## 4. Check the change against the ticket

Go through the acceptance criteria one by one: implemented where, tested by what. Anything missing is either done now or called out.

## 5. Report faithfully

- What you ran and the result (counts, not "all good"), what you proved fails without the change, what you exercised by hand.
- **What you did not verify, and why.** A skipped step stated plainly is far more useful than an implied "everything passed".
- If something failed, say so with the output. Don't round "mostly passing" up to "passing".
