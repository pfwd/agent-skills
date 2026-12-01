---
name: dependency-upgrade
description: Upgrade Composer or npm packages, or a framework (Symfony, Laravel, React, Node, PHP itself), safely - read the changelogs and upgrade guides, clear deprecations first, upgrade one step at a time with the project's checks after each, update config recipes, respect the runtime's version floors, and record breaking changes. Use when asked to upgrade or update dependencies, fix a vulnerable package, or move to a new major version.
---

# dependency-upgrade

Small, separate, verified steps. An upgrade that bundles ten packages and a refactor can't be reviewed or rolled back.

## 1. Plan

- Start from **dependency-check**'s report, or the specific package the user named.
- Group: **patch and minor** updates together in one change; **each major version** (and each framework upgrade) as its own change, ideally its own PR.
- Check the **runtime floor**: the new version may need a newer PHP or Node than production runs. Dev tooling has floors too (a test framework major may need a newer PHP than the app's own code). If production can't run it, stop and say so.
- Read the changelog and upgrade guide for every major version you cross, not just the target. List the breaking changes that affect this codebase (search for the APIs they mention).

## 2. Clear the way

- Fix deprecations reported on the *current* version first: framework deprecation logs, PHPUnit deprecations, React warnings in tests. A deprecation now is a breaking change in the next major.
- Make sure the checks pass before you start, so any failure afterwards is the upgrade's.

## 3. Upgrade

```sh
composer update vendor/package --with-dependencies      # one package and what it needs
composer require vendor/package:^3.0 --update-with-dependencies
npm install package@^5                                  # then commit package-lock.json
```

- Framework upgrades go one major at a time (6 → 7 → 8), each with its own checks.
- Symfony: update the version constraint (`extra.symfony.require` and `symfony/*` packages), run `composer update "symfony/*"`, then `composer recipes:update` to bring config recipes up to date, reviewing each diff. Laravel: follow the upgrade guide's checklist; consider its official upgrade tooling if the project uses it.
- Rector or codemods can automate API changes; review their output like any other change (and restore project formatting rules they break).
- Container base images and CI actions: bump to an exact version or digest, not a floating tag.

## 4. Verify each step

Run the project's full checks on its production runtime (see **verify-change**), plus the app itself: boot it, hit the main journeys, run the end-to-end suite. Watch for new deprecation notices.

## 5. Record

- The PR description lists what moved (from → to), the breaking changes handled, anything deferred, and the checks run.
- If the upgrade changed a constraint the project documents (a minimum PHP version, a pinned tool), update that documentation. If it was an architectural choice (a new major framework line), consider **record-adr**.
