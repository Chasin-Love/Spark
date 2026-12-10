# Electron Service Preflight Ordering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** eliminate the ContextId/window race caused by the Desktop E2E project preflight running concurrently with `wdio-electron-service` initialization in the same phase.

**Architecture:** `config.before` only saves worker specs and runs no browser commands; `mochaOpts.rootHooks.beforeAll` runs the renderer bridge preflight after WDIO has awaited all service/config `before` hooks. A real Mocha-managed root hook is required, not the WDIO config `beforeSuite` that swallows ordinary exceptions; a preflight rejection must abort the test body and produce a non-zero failure count, and `reloadSession()` is forbidden inside the same hook.

**Tech Stack:** WebdriverIO 9、`wdio-electron-service` 9、Mocha、Vitest、TypeScript。

## Global Constraints

- No fixed sleeps or pseudo-completion polling based on a single `browser.electron` field.
- The Mocha root `beforeAll` must reuse `currentE2EWorkerSpecs`, keeping the spec attribution in errors.
- Using WDIO config `beforeSuite` as the failure barrier is forbidden; its ordinary exceptions do not propagate to Mocha.
- A preflight failure must not create a second Electron session inside the worker hook.
- The bug cause and fix rationale use Chinese comments, and the independent `before-suite` lifecycle is recorded.
- Keep the user's existing uncommitted I55 changes; this commit contains only the files listed in this plan.
- `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck` and `pnpm lint` must all run.

---

### Task 1: serialize Electron service and renderer preflight

**Files:**

- Modify: `docs/testing/desktop-e2e-runtime-performance.md`
- Modify: `packages/desktop/wdio.conf.ts`
- Modify: `packages/desktop/test/e2eWindowTargetBinding.test.ts`
- Create: `packages/desktop/test/e2eRendererBridgeRootHook.test.ts`
- Create: `packages/desktop/test/e2e/helpers/e2e-renderer-bridge-root-hook.ts`
- Modify: `packages/desktop/test/e2e/helpers/e2e-worker-isolation.ts`
- Modify: `packages/desktop/test/e2eWorkerIsolation.test.ts`
- Modify: `packages/desktop/test/e2e/reporting/e2e-reporting-types.ts`

**Interfaces:**

- Consumes: the WDIO `before(capabilities, specs)` and Mocha root `beforeAll` lifecycles.
- Produces: `before` only sets `currentE2EWorkerSpecs`; `mochaOpts.rootHooks.beforeAll` calls `runE2ERendererBridgePreflight(currentE2EWorkerSpecs)`; a failure is counted by Mocha as a root-hook failure and the test body does not run.

- [ ] **Step 1: write the failing config contract tests first**

In `e2eWindowTargetBinding.test.ts`, read `wdio.conf.ts` and assert that `before` does not call preflight, the config declares no WDIO `beforeSuite`, `mochaOpts.rootHooks` calls preflight and records `before-suite`, and the `runE2ERendererBridgePreflight` function fragment contains no `browser.reloadSession()`. In `e2eRendererBridgeRootHook.test.ts`, use a real Mocha runner to verify a preflight rejection produces one failure with the test body not executed, and the healthy path order is preflight then test body.

- [ ] **Step 2: run the tests and confirm they fail on the old implementation**

Run: `pnpm vitest run packages/desktop/test/e2eWindowTargetBinding.test.ts`

Expected: FAIL, with errors pointing at a still-declared `async beforeSuite`, a missing `rootHooks`, or the preflight function still containing `browser.reloadSession()`.

- [ ] **Step 3: implement the minimal fix**

Implement the following lifecycle structure in `wdio.conf.ts`:

```ts
async before(_capabilities, specs) {
  currentE2EWorkerSpecs = specs;
},
mochaOpts: {
  rootHooks: createE2ERendererBridgeRootHooks(async () => {
    await measureE2ELifecyclePhase("before-suite", { specs: currentE2EWorkerSpecs }, async () => {
      await runE2ERendererBridgePreflight(currentE2EWorkerSpecs);
    });
  }),
},
```

`createE2ERendererBridgeRootHooks` only registers the callback as a real Mocha `beforeAll`. `runE2ERendererBridgePreflight` runs `waitForE2ERendererBridgePreflight()` exactly once; it returns on success and calls `createE2ERendererBridgePreflightError(..., false)` directly on failure. Remove the now-unused `shouldRebuildE2ESessionAfterPreflightFailure` import, implementation and its unit test, and add `"before-suite"` to `E2ELifecyclePhase`.

- [ ] **Step 4: run the targeted unit tests and confirm they pass**

Run: `pnpm vitest run packages/desktop/test/e2eWindowTargetBinding.test.ts packages/desktop/test/e2eRendererBridgeRootHook.test.ts packages/desktop/test/e2eWorkerIsolation.test.ts packages/desktop/test/e2eReportingLifecycle.test.ts`

Expected: PASS，0 failures。

- [ ] **Step 5: run the mandatory verification**

Run: `pnpm --filter @spark/desktop typecheck:e2e`

Run: `pnpm typecheck`

Run: `pnpm lint`

Expected: all three commands exit 0; existing warnings and new failures are reported separately.

- [ ] **Step 6: review and commit**

Stage only this task's seven implementation/test files and two documents, review the staged diff, then commit:

```text
fix(desktop-e2e): serialize renderer preflight startup
```
