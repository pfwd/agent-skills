---
name: threat-model
description: Threat-model a feature before it's built - its assets, actors and trust boundaries, what could go wrong at each entry point (STRIDE - spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege), and the controls and negative acceptance criteria that prevent it. Use when planning work that adds or changes entry points, authentication, authorisation, multi-tenant or per-user data access, file handling, payments or secrets; plan-ticket runs it as part of planning. For auditing existing code instead, use security-audit.
---

# threat-model

The design-time partner to **security-audit**: it asks "what could go wrong?" while it's still cheap to change the design, and turns the answers into controls and tests.

## 1. Draw the feature

Briefly, in words or a list:

- **Assets:** what's worth protecting (personal or health data, payment state, credentials and tokens, another tenant's content, admin capabilities, availability).
- **Actors:** anonymous visitor, signed-in user, a user of *another* tenant or account, an owner or admin, a suspended or removed user, another service, an attacker holding a stolen token.
- **Entry points:** every route, API operation, form, webhook, command, scheduled job and message this feature adds or changes.
- **Trust boundaries:** browser to server, service to service, app to database, app to third parties, and between tenants.
- **Data flows:** where each asset is read, written, cached, logged, exported or sent.

## 2. Ask STRIDE at each entry point

| Threat | Ask |
|---|---|
| **Spoofing** | Can someone act as another user, tenant or service? Is every token's signature, audience and expiry checked? |
| **Tampering** | Can the request set fields it shouldn't (owner, tenant, role, price, status)? Is client-submitted state re-checked on the server, including across multi-step flows? |
| **Repudiation** | Would we know who did something sensitive, if it mattered? |
| **Information disclosure** | Can one tenant or user see another's data, by id, IRI, search, filter, export, error message, timing or log? Do responses include more than they should? |
| **Denial of service** | Can one user exhaust something shared (unbounded lists, uploads, expensive queries, emails sent)? |
| **Elevation of privilege** | Can a client do an owner's action? A suspended user keep access? A missing check on one operation (the item endpoint, the delete) bypass the others? |

Also: what happens when a dependency fails (auth server down, payment provider slow)? Fail closed, or open?

## 3. Decide the controls

For each credible threat, record the control (an authorisation rule, a database-level policy, validation, rate limit, audit log, re-verification step) and **a negative acceptance scenario that proves it**, e.g.:

```gherkin
Scenario: Another tenant's record can't be read
  Given a user of organisation B has an invoice
  When a user of organisation A requests it by id
  Then the response status is 404
```

Mark threats you accept, and why (low impact, out of scope, mitigated elsewhere).

## 4. Output

Put the result where the work is planned: the ticket's "Security and privacy" section (assets, the threats that matter, controls, negative scenarios added, accepted risks), or a short doc linked from it for a large feature. Flag anything that needs a decision as an open question; for an architectural one, see **record-adr**.
