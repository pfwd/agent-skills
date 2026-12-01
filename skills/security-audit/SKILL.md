---
name: security-audit
description: Run a manual security audit of a feature, a repo or a whole multi-repo project in PHP (Symfony, Laravel, WordPress) or React - authentication and authorisation on every entry point, CSRF, input handling, output escaping and XSS, raw SQL and injection, tenant and user data isolation, server-side re-verification of client-submitted state, secrets and error disclosure. Writes the result to a local markdown file, never a shareable link. Use when the user asks for a "security audit" or "security review of the project", or to check more than the current diff; for reviewing only the pending changes, use a diff-scoped security review instead.
---

# security-audit

A broad, standalone audit of however much of the project the user names (one feature, one repo, or everything), written up as a readable **local markdown report**. For "review my current changes before I commit", use a diff-scoped security review instead.

## Step 1: Scope it before diving in

Start from what the user named: one flow, one repo, or everything built so far. Then widen to the rest of the same trust boundary: "the AJAX calls" pulls in the endpoint behind them, the JavaScript that calls it, and any other form built around the same feature. Ask only if the scope is genuinely ambiguous.

Read the project's `CLAUDE.md`, `AGENTS.md`, `.claude/rules/` and security or architecture docs first: they often record the threat model (multi-tenancy, health or payment data) and past incidents worth re-checking.

## Step 2: What to check

Not a script to run mechanically: the places this kind of bug actually hides.

**Every entry point** (routes, controllers, API resources and operations, CLI commands, webhooks, message handlers, scheduled jobs):

- **Authentication:** which ones are public, and should they be? Is a token's signature, algorithm, audience, issuer and expiry actually verified, and does a missing or invalid token fail closed?
- **Authorisation:** is there a check on the *action and the object* ("can this user change *this* record"), not just "is logged in"? Look for operations with no security expression, voter or policy, and for checks done on a list endpoint but not on the item one.
- **CSRF:** every state-changing form or cookie-authenticated request carries and verifies a token. Token-authenticated (bearer) APIs are exempt; check which applies.

**Multi-tenant and per-user data**, where it applies:

- Is every query scoped (an ORM filter, a global scope, a repository convention)? Find raw queries, reports and background jobs that bypass it.
- Is the tenant or owner taken from the authenticated identity, never from the request body or a URL parameter the user controls?
- Can an object from another tenant be referenced by id or IRI in a write (a relation, a foreign key)?
- Is there a database-level backstop (row-level security), and does it fail closed when no tenant is set?

**Input:**

- Mass assignment: can a request set fields it shouldn't (owner, role, tenant, status, price)? Check serializer groups, `$fillable`/`$guarded`, form types.
- Validation on the server, never only in the browser.
- File uploads: type checked by content, size limited, stored outside the web root or served without execution, names not trusted.
- Unsafe deserialisation (`unserialize()` on user input), and `eval`/`exec`/`system`/`shell_exec` anywhere in the project's own code.

**Output and XSS:**

- Twig: `|raw`, `autoescape false`, and HTML built in PHP. Blade: `{!! !!}`. Plain PHP or WordPress: escaping at the point of output (`htmlspecialchars`, `esc_html`, `esc_attr`, `esc_url`), not "sanitised once upstream".
- React: `dangerouslySetInnerHTML`, `href`/`src` built from user data (`javascript:` URLs), direct DOM writes through refs. JavaScript generally: `innerHTML`/`.html()` fed with server- or user-derived data. Flag string-template helpers that would be unsafe with the wrong input, even if today's callers are safe.

**SQL and other injection:** raw SQL, DQL or query-builder strings built by concatenation; `ORDER BY`/column names taken from the request; LDAP, shell and header injection.

**Trust across requests:** when one request proposes something and a later one applies it (review-then-apply screens, multi-step checkouts, hidden form fields), does the apply step re-verify against current server state? A CSRF token proves the request came from your form, not that the data in it is still true. This is the most valuable thing to check and the easiest to miss.

**Sessions and tokens:** session fixation (is the session regenerated on login?), logout invalidating server-side state, refresh-token rotation and revocation on password change, password-reset tokens (single use, expiring, not leaked in referrers or logs).

**Redirects:** any redirect target influenced by the request (`?next=`, `returnUrl`) restricted to the app's own hosts.

**Secrets and errors:** secrets in the repo, client-side bundles or logs; debug mode, stack traces or raw upstream errors returned to callers.

**Framework specifics:**

- *Symfony:* firewall `access_control` order and patterns, `security:` expressions on API Platform operations, voters, `#[IsGranted]`, trusted proxies and hosts.
- *Laravel:* policies and gates, route middleware, `$guarded`, signed URLs, `APP_DEBUG` in production.
- *WordPress:* `register_rest_route()` without a proper `permission_callback`; forms and meta boxes with `wp_verify_nonce()` *and* `current_user_can()`; `wp_unslash()` before sanitising `$_POST`/`$_GET` (skipping it can corrupt JSON stored in meta); `$wpdb` queries without `prepare()`; `wp_redirect()` where `wp_safe_redirect()` is needed.

## Step 3: Calibrate severity honestly

Don't inflate a defence-in-depth gap into "critical" because it's a real finding, and don't wave off something that breaks a feature's own safety promise because it needs an admin to reach it. State who can reach it, what access they need, and the impact.

## Step 4: Write it up as a local markdown file

**Never publish the report to a shareable link** (an artifact, a gist, a public page): findings about a deployed system shouldn't get a URL by default.

- **Location:** the project's security docs folder if it has one (e.g. `docs/security/`); for a multi-repo project, the top-level repo when the audit spans several repos, otherwise that repo's own `docs/`.
- **Filename:** `<topic-slug>-audit-<YYYY-MM-DD>.md`.
- **Structure:** a one-sentence verdict (any critical or high findings?), the scope (what was reviewed and what deliberately wasn't), each finding with severity, file and line, what happens, a concrete failure scenario and a recommendation; a short "working well" section; then a prioritised fix order.
- Don't commit it unless asked. Leave it for the user to review.
