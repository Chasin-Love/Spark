# Subagent Child Tool Projection Post-Commit Fix Plan

## Goal

Without changing the existing background subagent, desktop continuous, web remote replayable behavior boundaries, fix the child tool projection problems found by the `0771f6312` post-commit review:

- A running snapshot must not downgrade a live terminal tool back to running;
- The complete metadata of tool identity/input must not be cleared together with the parent turn parser cache;
- When the foreground subscription switches task, it must not reuse the previous task's projection memory;
- BG21 must deterministically prove the child tool completes while the session is hidden;
- Clean up the confirmed-unused missing-update compatibility branch.

This plan only does the above closeout; it does not extend the restart/resume persistence protocol, and does not change the background runtime lifecycle.

## Phase 1: Running Snapshot Monotonic Merge

- [x] Add a failing "live terminal + stale running snapshot" test in `forgeChatMessages.test.ts`.
- [x] Confirm the test fails before implementation.
- [x] Change tool status merge to monotonic state merge, reusing the unified display identity merge.
- [x] Run `forgeChatMessages.test.ts`, confirming new and existing tests pass.

Acceptance: an already-terminal child tool is not revived by a running snapshot; a snapshot terminal can still close out a live running.

## Phase 2: Projection Metadata Lifecycle

- [x] Cover scheduled -> parent turn completed -> terminal result in UI projection tests.
- [x] Cover scheduled -> started/progress still carrying input/description in UI projection tests.
- [x] Cover the same cross-parent-turn scenario in services replayable projection tests.
- [x] Confirm the new tests fail before implementation.
- [x] Separate streaming JSON parser state from task-scoped complete tool metadata.
- [x] UI and services both reuse the shared metadata helper; all update branches uniformly carry the remembered input.
- [x] Run UI/services focused tests.

Acceptance: parent turn end only clears parser state, and does not lose a background child tool's name/input; desktop continuous and replayable recovery stay consistent.

## Phase 3: Task-Level State Isolation

- [x] Add a test that switching task A -> task B does not inherit projection memory.
- [x] Confirm the test fails before implementation.
- [x] On foreground subscription start, explicitly adopt the target task's hidden projection state, or create a fresh state.
- [x] Run related hook/projection focused tests.

Acceptance: duplicate tool ids do not inherit name/input across tasks; switching back to a still-running background task can keep taking over its own hidden state.

## Phase 4: Dead Code Cleanup

- [x] Confirm `patch-existing-only` has no callers via reference check.
- [x] Delete the unused union member and branch.
- [x] Delete the streaming parser dead fields left after the complete input migration.
- [x] Run message merge focused tests.

Acceptance: behavior unchanged; the missing tool update mode keeps only the semantics actually used.

## Phase 5: BG21 Deterministic E2E

- [x] Change the BG21 child Bash to sentinel/barrier control.
- [x] Switch away from the session after the child tool is running; confirm it is hidden before releasing the sentinel.
- [x] After switching back, assert the tool is still under the original Agent, terminal, with identity/input/output complete and no duplicate orphan card.
- [x] Update the case catalog, coverage matrix and fixture manifest descriptions.
- [x] Run fixture check, coverage audit, BG21/BG22.

Acceptance: the test no longer relies on fixed sleeps guessing timing, and truly covers both paths: terminal update while hidden and still running after switching back.

## Phase 6: Pre-Commit Verification

- [x] Run all related unit tests.
- [x] Run `pnpm typecheck`.
- [x] Run `pnpm lint`.
- [x] Run desktop E2E typecheck.
- [x] Run BG21/BG22 and background focused E2E.
- [x] Re-scan diff, dependents and desktop/replayable boundaries.
- [x] Confirm workspace changes are not auto-committed.

## Phase 7: Post-Review Race Closeout

- [x] Add a regression test forcing the running snapshot replace path, proving an old streaming snapshot does not overwrite newer live input/raw.
- [x] backfill and running replace share the same snapshot tool input/raw selection rules.
- [x] terminal tool result/error synchronously clears the streaming parser, complete input and tool name memory.
- [x] Run 6 projection/runtime focused test files, 319 tests passed total.
- [x] Run `pnpm typecheck`, `pnpm lint` and desktop E2E typecheck.
- [x] Run BG21, BG22 and ExitPlanMode session-switch E2E.

Acceptance: with snapshot and live streaming concurrent, input/raw does not regress; a finalized snapshot can still fill an empty preview; a terminal child tool leaves no parser state.

## Phase 8: Projection Equivalence Refactor and E2E Graduation Closeout

- [x] Run pre-refactor focused tests, confirming ExitPlanMode, running snapshot, UI/services projection baselines pass.
- [x] Converge tool projection memory standard initialization into the shared factory, keeping the lazy ensure compatibility boundary of partial state.
- [x] Converge complete input persistence and streaming raw buffer release into the shared lifecycle helper.
- [x] Delete the duplicate raw-kind resolution in snapshot input/raw selection, and let normal merge and running replace share the monotonic status selection helper.
- [x] Run focused tests, confirming behavior identical before and after the pure refactor.
- [x] Re-review UI, services, hidden monitor, ExitPlanMode and background control dependency chains.
- [x] Confirm BG21/BG22 are on the formal E2E path with no skip/only, and sync the catalog, matrix, fixture contract.
- [x] Run fixture check, coverage audit, BG21/BG22, ExitPlanMode E2E, typecheck, lint and diff check.
- [x] Commit per Conventional Commits after verification, no auto push.

Acceptance: provider/runtime/UI behavior unchanged after the three duplicate-logic convergences; ExitPlanMode can still fill parameters from a finalized snapshot; background child tool and top-right control restore/terminal behavior keep passing; formal E2E and repo gates all pass.
