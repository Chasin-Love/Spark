# BG26 429 Failure Projection Isolation Plan

**Goal:** Let BG26 deterministically verify failed notification, hover and restore with one real synthetic `429`, without changing normal product network logic.

**Architecture:** The BG26 worker both collapses retry to 0 and sets the dynamic replay server as a case-local HTTP proxy, forcing model requests through a Node http + dedicated `ProxyAgent` channel; other workers restore the environment from before WDIO startup.

## Constraints

- Do not modify `apps/spark-cli`, `packages/ui` or `product-projection.ts`.
- Do not add timeouts or change the provider's raw error.
- Do not extend desktop `continuous` or mobile `web-remote-replayable` semantics.

### Task 1: Record and Revert the Falsified Experiments

- [x] Revert the runner cleanup/abort order experiment.
- [x] Revert the registry single body-read experiment.
- [x] Delete the `server.maxConnections = 1` false-positive test.
- [x] Prove with real E2E that neither `closeConnection` nor retry=0 alone stably fixes BG26.

### Task 2: Isolate the BG26 Worker Request Channel

- [x] Add a focused RED test requiring BG26 to set retry=0 and bind the current replay proxy, with later workers restoring the original values.
- [x] Implement worker-scoped environment isolation and go GREEN.
- [x] Delete the retry fixture BG26 no longer uses and run the fixture contract check.

### Task 3: Verify and Commit

- [x] Run BG26 twice consecutively as-is, confirming 1 passed both times.
- [x] Verify from capture/log one child 429, `maxAttempts=1`, child failed and the parent notification's raw error.
- [x] Run `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck`, `pnpm lint`.
- [ ] Commit `test(e2e): isolate BG26 failure projection`.
