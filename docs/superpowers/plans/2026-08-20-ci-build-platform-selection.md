# CI Build Platform Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** let a GitLab pipeline pick the automatic packaging platforms through an optional `SPARK_BUILD_PLATFORMS` full-token list; when unset, all six platforms stay fully automatic, and unselected platforms remain non-blocking manual jobs.

**Architecture:** define six per-platform hidden rules templates in `.gitlab/ci/30-build.yml`, reused by each job through GitLab `!reference`. The same platform rules apply to installer builds, the macOS CUA Helper and Feishu notifications, avoiding auto-building helpers or sending notifications for unpackaged platforms; only MR, web and API pipelines support trimming, while tag and `ci/*` release chains stay all-platform automatic.

**Tech Stack:** GitLab CI YAML, Vitest, TypeScript text contract tests.

---

## File structure

- Modify `packages/desktop/test/gitlabCiBuildGraph.test.ts`: verify the six platforms' full tokens, default-auto, unmatched-manual contracts, and that the macOS helper / per-platform notifications reuse the corresponding rules.
- Modify `.gitlab/ci/30-build.yml`: define the platform rules templates, and have the six build jobs and two CUA Helper jobs reference them.
- Modify `.gitlab/ci/40-notarize-notify.yml`: have the six notification jobs reuse the corresponding platform rules, keeping the existing priority of the sandbox/test-tag notification ban; unselected platforms' notifications keep a non-blocking manual entry, waiting for the corresponding manual build via `needs`.

### Task 1: add failing CI graph contract tests

- [x] In `packages/desktop/test/gitlabCiBuildGraph.test.ts`, add auxiliary assertions reading each platform job's `rules` reference.
- [x] Add six platform rules template tests: assert `on_success` when `SPARK_BUILD_PLATFORMS` is null/empty string, `on_success` when the `(^|,)platform(,|$)` full-token regex hits, and a final fallback to `manual` with `allow_failure: true`.
- [x] Add a job mapping test: the six build, two CUA Helper and six notification jobs must reference the corresponding platform rules.
- [x] Run `pnpm exec vitest run packages/desktop/test/gitlabCiBuildGraph.test.ts`, expected to fail because the rules templates do not exist yet.

### Task 2: implement platform-parameterized scheduling

- [x] In `.gitlab/ci/30-build.yml`, add the `.rules:build-platform:<platform>` hidden templates; each template has three rules: default-auto, full-token auto, and non-blocking manual otherwise, with Chinese comments recording the problem cause and the reason for scheduling before runner selection.
- [x] Add `rules: !reference [.rules:build-platform:<platform>, rules]` to the six installer build jobs.
- [x] Add the corresponding macOS `rules` references to the two CUA Helper jobs, and remove the old unconditional-auto rule from the helper shared template.
- [x] In `.gitlab/ci/40-notarize-notify.yml`, declare rules for the six notification jobs: first keep the sandbox/test-tag `when: never`, then reuse the corresponding platform selection rule; unselected means a non-blocking manual job, and the existing `needs` waits for the corresponding build.
- [x] Run the focused Vitest, expected to pass.

### Task 3: verify and commit

- [x] Run `node scripts/ci/ci-lint-pipeline.mjs` to verify the repo CI static gates.
- [x] Run `pnpm typecheck` and record the full result.
- [x] Run `pnpm lint` and record the full result.
- [x] Run `git diff --check` and re-check that the changes only cover the spec, plan, tests and CI scheduling.
- [ ] Commit with Conventional Commits: `chore(ci): support selectable build platforms`.
