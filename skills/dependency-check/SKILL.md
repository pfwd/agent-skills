---
name: dependency-check
description: Audit a project's dependencies - Composer and npm packages, plus container base images and CI actions - for known vulnerabilities, outdated and abandoned packages, licence problems, unused or misplaced packages, and loose version pinning, then report what to do about each, ranked. Use when asked to "check dependencies", "audit packages" or "see what's outdated", on a regular schedule, or before planning upgrades (see dependency-upgrade for doing them).
---

# dependency-check

Report only; changing versions is **dependency-upgrade**'s job. Run the tools where the project runs (often inside its container, on its production runtime version), so results match reality.

## 1. Known vulnerabilities

```sh
composer audit                       # PHP: advisories for installed packages
npm audit --omit=dev                 # JS: what ships; then npm audit for dev tooling too
```

For each advisory: is the vulnerable code path reachable in this project? Is the package only used in development or tests? Is a fixed version available within the current constraint?

## 2. Outdated and abandoned

```sh
composer outdated --direct           # direct dependencies only; --major-only for the big ones
npm outdated
```

- Note how far behind each is (patch, minor, major) and whether the project's runtime blocks an upgrade (a package may require a newer PHP or Node than production has).
- Abandoned packages: Composer prints a warning; for npm, check the repository's last release and archive status. Note any suggested replacement.
- Frameworks: is the version still supported (security fixes) and until when?

## 3. Other things to look for

- **Licences:** `composer licenses`, `npx license-checker --summary`. Flag copyleft (GPL, AGPL) or missing licences in anything that ships, if the project's distribution model cares.
- **Unused or misplaced packages:** a runtime dependency only used in tests (should be dev), or a package nothing imports (`composer-unused`, `npx depcheck`, then confirm by searching).
- **Pinning:** container images and CI actions pinned to a floating tag (`latest`, `1`, `v4`) rather than an exact version or digest; lockfiles present and committed for applications.
- **Automated updates:** is Dependabot or Renovate configured? If not, note it as a recommendation.

## 4. Report

A short table per finding, ranked: **vulnerable and reachable**, then **unsupported or abandoned**, then **major versions behind**, then hygiene (licences, unused, pinning).

| Package | Current | Latest | Issue | Recommendation |
|---|---|---|---|---|

Recommend: upgrade now (with **dependency-upgrade**), file a ticket (with **plan-ticket**, following the project's conventions), or accept with a reason. Don't change any versions as part of the check.
