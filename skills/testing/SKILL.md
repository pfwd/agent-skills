---
name: testing
description: Decide what to test and at which level, turn a ticket's acceptance criteria into tests, and write tests that would actually catch the bug - PHPUnit (or Pest) for PHP, Vitest or Jest with Testing Library for React, Playwright (optionally with Gherkin via playwright-bdd) end to end. Use when writing or reviewing tests for a change, adding tests to untested code, or turning acceptance criteria into executable scenarios.
---

# testing

A test is worth having only if it would fail when the behaviour it describes breaks. Everything below serves that.

## 1. Start from the behaviour, not the code

- Read the ticket's acceptance criteria and testing steps first. Each scenario should end up as at least one test; a scenario with no test is unverified.
- Add the cases the criteria imply but don't spell out: empty, first-of-its-kind, boundary values, permission denied, another user's or tenant's data, invalid input, partial failure, repeated or concurrent requests.
- For a bug: first write the test that reproduces it.

## 2. Pick the cheapest level that proves it

| Level | Use for | PHP | React / JS |
|---|---|---|---|
| Unit | Pure logic: value objects, calculations, validators, builders | PHPUnit / Pest, no framework boot | Vitest / Jest |
| Integration | The code with its real collaborators: database, framework, serializer, HTTP kernel | Framework test client (e.g. Symfony `WebTestCase`, Laravel HTTP tests) against a real database | Testing Library rendering real components, network mocked at the boundary (e.g. MSW) |
| End to end | What a user or API client actually experiences, across services | Playwright against the running stack | Playwright |

- Security and isolation rules (authorisation, one tenant's or user's data never reaching another) need integration or end-to-end tests that go through the real stack, not unit tests with mocks.
- Keep end-to-end tests for journeys and acceptance criteria; don't push every edge case up there.

## 3. Write tests that can fail for the right reason

- **Prove it:** after the test passes, break the code it covers (revert the fix, remove the check) and watch it fail, then restore. A test that passes either way tests nothing.
- **Assert outcomes, not implementation:** the response, the stored state, what the user sees. Avoid asserting which private method was called.
- **Mock only what you don't own** (third-party APIs, the clock, email delivery). Use the real database, framework and your own classes. Classes marked `final` can't be mocked anyway: build a real instance with mocked dependencies.
- **One behaviour per test**, named as a sentence: `testAnotherTenantsInvoiceIsNotFound`, `it('shows an error when the email is taken')`.
- **Deterministic:** no reliance on test order, wall-clock time, randomness or shared state. Make data unique per run (emails, slugs) so end-to-end suites can run in parallel and be re-run without resetting anything. Wrap database tests in a transaction that rolls back (e.g. `dama/doctrine-test-bundle`, `RefreshDatabase`).
- **React:** query by role and accessible name (`getByRole('button', { name: 'Save' })`), interact with `user-event`, await what the user would see. Don't test component internals or snapshot whole trees.
- **Playwright:** use role- and label-based locators and web-first assertions (`await expect(locator).toBeVisible()`); never fixed sleeps. Keep shared steps in support helpers.
- **Gherkin acceptance tests:** keep the ticket's wording in the `.feature` file so a reviewer can compare them line by line; mark scenarios that need manual steps (e.g. restarting a service) with a tag and say how to check them by hand.

## 4. Fit the project's conventions

Read the project's `CLAUDE.md`, `AGENTS.md`, rules and README for: where tests live (often mirroring `src/` one-to-one), coverage strictness (e.g. PHPUnit's `requireCoverageMetadata`, where every class a test runs must be declared with `CoversClass`/`UsesClass`), how to run the suite (often inside a container, against a specific runtime version), and how end-to-end tests are run.

## 5. Run and report

- Run the whole suite, not just the new tests: a change elsewhere (a new listener, a new required field) often breaks other tests.
- Report: which scenarios are covered and by which tests, what you proved fails without the change, and anything left untested and why. See the **verify-change** skill.
