# CI Cache Strategy: Workspace Persistence Replaces GitLab Cache

> Spec-first document. This page defines the only legal strategy for Node dependency caches such as `.pnpm-store` / `.npm-cache` in CI,
> and the validation rules of the regression guard. Update this page before changing the cache strategy.

## 1. Background and Problem

Measured (pipeline #260842, MR !1954, 2026-08-13): several jobs lost time to GitLab cache archive/extract:

| Job | Total time | restore_cache | archive_cache | Share |
| --- | --- | --- | --- | --- |
| `build:desktop:app` | 670s | 173s | 474s | 97% |
| `build:remote:assets` | 939s | 271s | 611s | 94% |
| `build:linux:arm64` / `x64` | 340s / 356s | 26s | 89s | ~34% |

Root-cause chain:

1. **No shared cache server.** The job log clearly outputs `No URL provided, cache will not be uploaded to shared cache server`,
   and the cache zip only lives on the local disk of the runner, never reaching other machines.
2. **The shell runner workspace is reused across jobs.** `GIT_CLEAN_FLAGS` already excludes `.pnpm-store/` `.npm-cache/`;
   these directories naturally survive between two jobs, and the cache "extract-and-overwrite" is identical to the workspace content, a pure no-op.
3. **Store bloat amplifies the cost.** `.pnpm-store` accumulated to 738,472 files (the pnpm store only grows;
   a single runner workspace holds the union of the lockfile dependencies of all branches; `pnpm store prune` is intentionally disabled
   because of reflink conflicts with parallel jobs (`ERR_PNPM_ENOENT`), see the maintain-node-cache comment in `.gitlab/ci/10-scripts.yml`),
   so a single archive degraded from the 40~60s estimated in the template comment to 474s/611s.

The repo already holds a verified counterexample: the Windows packaging job (pull-only, no local cache hit) runs pnpm install in only 25s,
the macOS packaging job in only 7.3s; `ELECTRON_CACHE` (GB-scale) never goes through GitLab cache, relying purely on `GIT_CLEAN_FLAGS`
workspace persistence. **"Workspace persistence" is a pattern proven viable on the Windows/macOS/Electron chains.**

## 2. Decision

```
[Deprecated]                               [Only legal]
GitLab cache packaging node deps           GIT_CLEAN_FLAGS exclusions + workspace reuse
  job end: enumerate+compress 730k files   job end: no action (0s)
  job start: extract over identical content job start: direct workspace hit (0s)
```

- **Node dependency caches (`.pnpm-store` / `.npm-cache` / `.next/cache`) never declare GitLab cache.**
  Workspace persistence (`GIT_CLEAN_FLAGS` exclusions) is the single source of truth.
- **`packages/desktop/mock-cdn/` (remote assets binaries) also switches to workspace persistence**;
  invalidation relies on the old-release cleanup logic already inside the `build:remote:assets` script,
  and the `remote-assets-cache-key.txt` key aggregation mechanism that served it is deprecated and deleted.
- A cold start (new runner / cleaned workspace) accepts one full `pnpm install`:
  measured 25s (Windows, npmmirror) to 121s (full macOS), negligible against the archive waste.
- `.ci:maintain-node-cache` (24h `npm cache verify` + corrupt-store isolation, rebuild and retry) stays,
  owning workspace store health and disk governance.

## 3. Change List

| File | Change |
| --- | --- |
| `.gitlab/ci/00-workflow.yml` | remove the `.ci:npm-cache` / `.ci:npm-cache:pull` templates; append `-e packages/desktop/mock-cdn/` to `GIT_CLEAN_FLAGS` |
| `.gitlab/ci/30-build.yml` | remove all cache references from `build:desktop:app`, `.build:linux:template`, `build:remote:assets` (two caches) and the macos/cua-helper/web-remote-control/windows templates |
| `.gitlab/ci/remote-assets-cache-key.txt` | delete (cache-key aggregation mechanism deprecated) |
| `scripts/ci/ci-lint-pipeline.mjs` | add the guard (rules in §4) |
| `scripts/test/ci-lint-pipeline.test.mjs` | guard unit tests (node:test) |
| `docs/desktop-ci-cd.md` | sync the 00-workflow.yml description (remove "npm/pnpm cache templates") |

## 4. Regression-Guard Rules

`node scripts/ci/ci-lint-pipeline.mjs` scans `.gitlab-ci.yml` and `.gitlab/ci/*.yml`. Rules:

- **R1**: in any `cache:` declaration (block form, `paths:` list, flow list, `!reference` reference), the paths
  must not contain `.pnpm-store` / `.npm-cache` / `.next/cache`.
- **R2**: no `!reference` to `.ci:npm-cache` / `.ci:npm-cache:pull` may appear (the templates are deleted; any occurrence is a broken reference).
- **R3**: for every entry with a top-level `workflow:`, the `GIT_CLEAN_FLAGS` after merging unconditional local includes must contain the exclusions;
  `node_modules/`、`.pnpm-store/`、`.npm-cache/`、`.tmp/`、`.electron-cache/`、`.electron-builder-cache/`、`packages/desktop/mock-cdn/`。
  the entry's own variables take precedence over includes; a conditional include is not treated as guaranteed cache protection, so protection cannot silently lapse with a condition.
- The normal pipeline and the standalone security pipeline of release MR / schedule both include `.gitlab/ci/05-workspace-variables.yml`,
  reusing the Node version, dependency and Electron cache locations, registry, cleanup exclusions and submodule strategy; product release variables are still maintained by the normal entry.
- Both normal build and security jobs install dependencies first, then run the cache guard; the `yaml` used by the guard must be declared explicitly by the root project, never relying on workspace cache or hoisting from subpackages.
  The cold-start regression must be verified executable after install in a temporary directory without `node_modules`. Verification must also inspect the actual `get_sources` log beyond config tests,
  confirming that a reused runner did not delete the persistent directories above.

If GitLab cache ever needs restoring for some directory, the criteria (all required, and this page plus the guard must be updated first):
1. the directory is cleaned by the git clean of `get_sources` (workspace persistence cannot cover it); and
2. the re-fetch cost is significantly higher than the archive/extract cost; and
3. a shared cache server is configured (otherwise the cache only ever lives locally and archiving is wasted work).

## 5. Store Bloat Governance (Disk Layer)

After the strategy switch, bloat degrades from "20 minutes wasted per pipeline" to "slow disk growth". Governance options:

- **A (recommended)**: a nightly off-peak schedule pipeline where a single job exclusively owns the runner and rebuilds with `rm -rf .pnpm-store`
  (an exclusive job means no reflink concurrency conflict; the cost is a full ~2min install for the first job the next day).
- **B**: accept the status quo and clean manually when the runner disk watermark alarms.

## 6. Expected Effect

| Job | Before | After |
| --- | --- | --- |
| `build:desktop:app` | 11m10s | ~25s |
| `build:remote:assets` | 15m39s | ~60s |
| `build:linux:arm64` / `x64` | 5m41s / 5m57s | ~4m05s / ~4m20s |
| Pipeline overall (MR) | ~34min | ~23min (critical path `build:windows:arm64` 22.5min) |
