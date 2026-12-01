---
name: privacy-review
description: Review a feature that handles personal data - especially special-category data such as health - for data protection - what data, why, on what lawful basis, minimisation, who can see it, retention and deletion, export and other data subject rights, processors and transfers, security, and whether a DPIA is needed - and record the open questions for the data controller. Use when planning or changing anything that collects, stores, shows, shares, exports or deletes personal data; plan-ticket runs it as part of planning. Not legal advice.
---

# privacy-review

Privacy decisions are product decisions, and they're far cheaper before the data model exists. This skill makes them explicit; it doesn't replace advice from a data protection professional, and it says so in its output. The questions follow UK GDPR / EU GDPR, which most other regimes resemble.

## 1. Inventory the data

For each piece of personal data the feature touches:

- **What:** the field, and whether it's special-category (health, biometrics including photos used for identification, racial or ethnic origin, religion, sexual orientation, etc.) or about children.
- **Whose:** clients, staff, visitors, third parties mentioned in it.
- **Where:** stored (which table, file store, logs, analytics, backups), sent (emails, third-party APIs, processors) and shown (which screens, exports, APIs).

## 2. Ask the questions

| Area | Question |
|---|---|
| **Purpose** | What is each item used for? Is anything collected "just in case"? |
| **Lawful basis** | Contract, consent, legitimate interests...? Special-category data also needs an Article 9 condition, usually explicit consent. Who records the consent, and how is it withdrawn? |
| **Minimisation** | Is every field needed? Could it be optional, coarser (age range, not date of birth) or derived instead of stored? |
| **Access** | Who can see it: the person, their account manager or an admin, other users in the same organisation, support staff? Is that enforced in code and the database, and tested? |
| **Retention** | How long is it kept, and what deletes it? What happens when someone leaves or closes their account? Backups and logs? |
| **Rights** | Can the person see, export (portability), correct and delete their data? How long would a request take today? |
| **Roles** | Who is the controller and who the processor (e.g. a platform and its business customers)? Which third parties process it, where, and under what agreement? |
| **Security** | Encryption in transit and at rest, access logging, photos and files not publicly addressable. See **threat-model** for the access paths. |
| **Transparency** | Does the privacy notice cover this use? |

## 3. Is a DPIA needed?

A Data Protection Impact Assessment is required for processing likely to be high risk. Flag one as needed when the feature processes special-category data at scale, monitors people systematically, profiles them, combines datasets, or involves vulnerable people. A DPIA is the controller's document: list what it needs to cover, don't write it as if it were final.

## 4. Output

In the ticket's "Security and privacy" section (or a linked doc for a large feature):

- the data inventory (short table);
- requirements to build: access rules, retention and deletion jobs, export, consent capture, with acceptance scenarios for each;
- **open questions for the controller** (lawful basis, retention periods, wording), with the decision needed before the feature ships;
- whether a DPIA is needed, and what it should cover;
- a line noting this is a technical review, not legal advice.
