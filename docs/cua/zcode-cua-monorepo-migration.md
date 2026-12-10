# Merging zcode-cua into the z-code monorepo

## Goal

`@spark/cua` (CUA producer: MCP server, Helper runtime, `ax_native.node`, node_repl SDK, official Skill) moves from the standalone repo `git.example.invalid/codegeex/zcode-cua` into z-code's `packages/spark-cua/`, becoming an ordinary workspace package:

- Consumers uniformly use `workspace:*`; no more git SHA pins, and no more private-repo credentials like `SPARK_CUA_GIT_TOKEN`.
- `dist/` is not committed to git; it is produced by `pnpm build:cua`. The root `prepare` and CI build it automatically after install.
- CUA unit tests, evals, and on-machine e2e join z-code CI; z-code desktop packaging uses the in-workspace build artifacts directly.
- Licensing follows z-code (Apache-2.0), and the TypeScript toolchain aligns with the root repo.

Import baseline: `zcode-cua@4a3c507dd16f3ed840e87bc92e709ce339e6a4f3` (v0.6.4), landed as one squash snapshot commit, with an `Imported-From` trailer recording the source.

## Directory

```
packages/spark-cua/
  src/            TypeScript source (MCP server, broker, Helper, SDK); src/native/ holds the ax_native N-API source
  binding.gyp     ax_native.node build description
  test/           vitest unit tests (the cua project of the root vitest)
  tests/          python unittest, parity fixtures (only <1MB samples kept)
  evals/          zcode-gui-eval (independent lockfile, not in the workspace)
  scripts/        build / native / live smoke / on-machine e2e gate
  plugin/         the single source of truth for the official Skill (SKILL.md) and plugin.json
docs/cua/producer/ externally valid CUA producer documentation
```

## Content not moved in with the migration

| Content                                                                                          | Reason                                                |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `dist/`                                                                                          | becomes a build artifact                              |
| Standalone-repo CI (`.gitlab-ci*`, lore trailer, merge gate, AI review, dist freshness, package smoke) | replaced by z-code CI and MR conventions       |
| remote smoke (Linux/Windows remote act-verify, frame-pixel remote gate)                          | depends on private remote machines, not reproducible inside the repo |
| Large parity fixtures (the 11 sample groups >=1MB and their derivatives)                          | repo size; oracle trimmed in sync, remaining samples still cover all encoding paths |
| Internal process documents (test evidence, plans, known issues, CI procedures)                   | only valid for the original repo's maintenance process |
| Original MIT LICENSE, standalone lockfile                                                        | licensing and dependency locking follow z-code        |

## Versioning and pin

- The single source of truth for the CUA version: `version` in `packages/spark-cua/package.json`. It is still inlined into `SERVER_VERSION` at build time.
- The pin toolchain is deleted: `bump-zcode-cua-producer.mjs`, `check-cua-baseline.mjs`, `sync-skill-from-zcode-cua.mjs`, `upstream.json`.
- `check-version-coherence.mjs` reads the workspace package's `package.json` and `plugin/` directly; the plugin-side Skill is synced from `packages/spark-cua/plugin/`, with the 14 KiB budget guard kept.
- The Windows Helper artifact name `@spark/cua-helper-runtime` is kept as a release-artifact name, no longer an npm dependency alias.

## Build chain

```
pnpm install
  └─ zcode-cua install hook: node-gyp compiles ax_native.node (best-effort on non-macOS/failure)
  └─ root prepare：husky && pnpm build:cua
        └─ tsc -b tsconfig.build.json && node scripts/build.mjs  → packages/spark-cua/dist
Consumers (desktop / services / cli adapters / core / node-repl-host / zcode-cua-plugin)
  └─ resolve @spark/cua via the workspace symlink → dist/**
```

`typecheck`, CUA standalone tests, `dev:desktop`, `build:cua-helper`, and the CI install step all depend on `dist` already existing.

The eval dependency regression test also verifies that CI install runs before the evaluator, and that the root `prepare` calls `build:cua` pointing at the workspace producer. CI no longer separately reruns `pnpm build:cua`, and tests must not keep requiring this removed command.

In-package lint uses its own `packages/spark-cua/.oxlintrc.json` (oxlint default rules, same as the original repo), not inheriting the root config's `max-lines`; the root `pnpm lint` skips this package via `ignorePatterns`.

## CI

| job                  | Trigger                                                                               | Content                                                                  |
| -------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `cua:unit:macos`     | MR changes `packages/spark-cua/**` (released via `approve:merge-request`) or a web/api manual pipeline | install (root prepare builds dist) → typecheck + oxlint → vitest cua project |
| `cua:eval:macos`     | same as above                                                                         | zcode-gui-eval definition validation and node test, all python unittest  |
| `cua:real-e2e:macos` | manually triggered under MR / web / api, failure does not block                       | start the product broker, run the CUA e2e gate on a real machine         |
| Helper build/packaging | original rules                                                                      | producer SHA takes `CI_COMMIT_SHA`, version takes the workspace package  |

Docker / Jenkins no longer rewrite git URLs or inject zcode-cua credentials (the Jenkins `zcode-cua.gitlab-read` can be reclaimed):

- web-share: involves no CUA at runtime or build time; the image contains no git and does not copy `packages/spark-cua`.
- web-remote-control v4: puts `packages/spark-cua` into the build context, runs `pnpm build:cua` after `pnpm install --ignore-scripts`, then builds the Web.

Both images install with `--ignore-scripts`, naturally skipping native compilation.

## Verification

- After `pnpm install`, `packages/spark-cua/dist` and `ax_native.node` exist.
- `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (including the cua project), and `pnpm verify:pre-push` pass.
- `pnpm build:cua-helper` produces the Helper.
- `SPARK_CUA_DEV_MODE=1 pnpm dev:desktop` brings up the Helper and completes a real CUA call.
