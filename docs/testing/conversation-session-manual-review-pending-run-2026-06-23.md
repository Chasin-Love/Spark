# Conversation Session Manual Review Pending Run - 2026-06-23

This record supports the `packages/desktop/test/e2e/conversation-session/manual-review/pending/`
spec-by-spec review migration: a spec is moved back only after the pending spec passes as a whole file and its assertion semantics are fit for default acceptance.
`packages/desktop/test/e2e/conversation-session/`。

This document is a historical run record from 2026-06-23 to 2026-06-24 and does not mean these specs are still in formal admitted state today. The later V4 migration re-demoted historical conversation specs, including `conversation-session-turn-steer-probe.test.ts`, to `manual-review/pending`; the current physical paths and formal gate status follow [conversation-session-e2e-coverage-matrix.md](./conversation-session-e2e-coverage-matrix.md). "Converted to default conversation E2E" below only describes the promotion and rerun results at that time.

## Run Commands and Artifacts

Single run:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/manual-review/pending/conversation-session-compact-auto.test.ts'
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260623-153459-510/summary.md`

Batch sequential run:

```bash
SPARK_E2E_MANUAL_REVIEW=1 SPARK_E2E_SPEC='<remaining pending specs>' pnpm --filter @spark/desktop exec wdio run wdio.conf.ts
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260623-154027-061/summary.md`
- Wrapper log: `tmp/manual-review-run-20260623154025/wdio.log`

Pending specs found after a rerun:

```bash
SPARK_E2E_MANUAL_REVIEW=1 SPARK_E2E_SPEC='./test/e2e/conversation-session/manual-review/pending/conversation-session-running-send-now.test.ts' pnpm --filter @spark/desktop exec wdio run wdio.conf.ts
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260623-160950-505/summary.md`

Pending specs confirmed by a rerun after manual interference:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/context/conversation-session-compact-interrupted.test.ts'
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260623-163701-534/summary.md`

Pending specs confirmed by a rerun after stripping auto compact retry:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/manual-review/pending/conversation-session-compact-auto.test.ts'
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-042921-602/summary.md`

Edit spec promoted after adding compact running toast assertions:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/editing/manual-review/pending/conversation-session-edit.test.ts'
```

- Manual summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-064810-462/summary.md`
- Manual result: 2 passed. Confirmed the `held queue + duplicate /compact while compacting`
  scenario passes: a duplicate `/compact` pops the toast saying compaction cannot run while running, is not queued, adds no new compact request,
  and is not shown as a normal user message.
- Default-path rerun:

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec './test/e2e/conversation-session/editing/manual-review/pending/conversation-session-edit.test.ts'
```

- Default summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-070956-672/summary.md`
- Default result: 2 passed. Moved out of `manual-review/pending` and converted to default conversation E2E.
- Capture note: D10's stop-interrupt window depends on the slow-stream replay fixture; a real DeepSeek capture
  may already be completed when the first visible delta appears, so it cannot be a stable stop gate. On promotion, a
  default fixture dedicated to edit rerun was added, and a different reply `upstream-e2e-edit-rerun-ok` proved the edit
  does trigger a new query.

Default-path rerun after the turn steer probe's promotion:

```bash
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/execution/conversation-session-turn-steer-probe.test.ts'
```

- Summary: `packages/desktop/.e2e-artifacts/desktop-e2e-20260624-070258-617/summary.md`
- Result: 3 passed. Moved out of `manual-review/pending` and converted to default conversation E2E. This spec
  explicitly switches back to `queue` interaction behavior covering M01-M05; `guide` mode continues to be covered by
  `conversation-session-running-guide-steer.test.ts`.

Companion runtime retry unit test:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-compact.test.ts -t "retries auto compact up to three attempts before continuing the turn"
```

- Result: 1 passed

## Migrated

The following specs pass as whole files and still pass after being rerun from the default path; they have been moved to
`packages/desktop/test/e2e/conversation-session/` with coverage matrix paths written back.

| Spec                                                   | Result                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| `conversation-session-compact-manual-queue.test.ts`    | pass                                                               |
| `conversation-session-compact.test.ts`                 | pass                                                               |
| `conversation-session-config-and-multisession.test.ts` | pass; after the 2026-06-24 fix for completed sessions misjudged as failed, the default-path rerun passes |
| `conversation-session-first-send.test.ts`              | pass                                                               |
| `conversation-session-goal-queue.test.ts`              | pass                                                               |
| `conversation-session-queue-operations.test.ts`        | pass                                                               |
| `conversation-session-running-guide-steer.test.ts`     | pass                                                               |
| `conversation-session-stop-empty.test.ts`              | pass                                                               |
| `conversation-session-stop-held-queue.test.ts`         | pass                                                               |
| `conversation-session-turn-steer-probe.test.ts`        | pass; after adding the queue precondition and slow tool final fixture on 2026-06-24, the default-path rerun passes |
| `conversation-session-edit.test.ts`                    | pass; after adding the D10 slow-stream stop gate and edit rerun fixture on 2026-06-24, the default-path rerun passes |

## Passed but Not Migrated

| Spec                                                       | Reason                                                                                                                                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `conversation-session-compact-auto.test.ts`                | Passed in a 2026-06-24 rerun. G01 has been stripped to the first-compact-success main path, and G08-G10 retry coverage is now carried by `apps/spark-cli/packages/core/tests/runtime-compact.test.ts`; default-path migration and the default gate rerun have not been run yet. |
| `conversation-session-compact-timeline-projection.test.ts` | Passes under the pending path, but when rerun from the default path both tests fail outright: the spec still requires `SPARK_E2E_MANUAL_REVIEW=1`. The manual-only dependency must be removed, or a default replay basis added, before migrating.                           |
| `conversation-session-compact-interrupted.test.ts`         | Passed in a 2026-06-24 rerun, confirming the previous failure came from manual interference; default-path migration and the default gate rerun have not been run yet.                                                                                                    |
| `conversation-session-model-switch-auto-compact.test.ts`   | Passes under the pending path, but when rerun from the default path N06 cannot capture the complete request after auto compact finishes. A default replay/capture basis must be added before migrating.                                                            |
| `conversation-session-running-send-now.test.ts`            | All 4 tests pass, but the last one's title and assertion are explicitly reproducing a current bug: rapidly clicking immediate steer sends twice and consumes an unclicked queue item. That assertion cannot be default acceptance semantics; it must first be changed to ideal product semantics before migrating.          |

## Failure List

| Spec                                                       | Failure                                                                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `conversation-session-fork.test.ts`                        | The parent session goal + held queue fork scenario did not find the expected queue; after edit the fork still copied the old branch text.                                      |
| `conversation-session-goal-run-cases.test.ts`              | MR-GOAL-07: the queue count did not become 3; MR-GOAL-11: the queued goal's immediate send button did not appear.                                                 |
| `conversation-session-goal-session-model.test.ts`          | The queued goal's current model request capture did not match expectations; after the session switch the DeepSeek model did not return to `deepseek-v4-flash`.                               |
| `conversation-session-goal.test.ts`                        | The completed/running/held queue `/goal` assertion expected kind `goal`, but got `turn-steer`.                                           |
| `conversation-session-interrupted-actions.test.ts`         | In the interrupted scenario no clickable stop button appeared.                                                                                       |
| `conversation-session-model-config.test.ts`                | Session A's first request captured `deepseek-v4-pro/max`, not matching the toolbar selection.                                                               |
| `conversation-session-model-switch-compact.test.ts`        | After switching to secondary the model did not switch to `deepseek-v4-pro`.                                                                                |
| `conversation-session-model-switch-queue.test.ts`          | In the model-switch-before-running-queue-consumption scenario kind was expected as `text`, but was `turn-steer`.                                                         |
| `conversation-session-model-switch-tool-edit-fork.test.ts` | The tool window could not find the `deepseek-v4-pro` option; the later edit/fork model switch and new-task click failed.                                                |
| `conversation-session-prewarming-queue.test.ts`            | In the continue-typing-while-prewarming scenario kind was expected as `text`, but was `turn-steer`.                                                                  |
| `conversation-session-running-actions.test.ts`             | In the no-fork/edit-while-running scenario the expected assistant text did not appear. A later manual review on 2026-06-24 passed, and it has been migrated into the default replay path.              |
| `conversation-session-running-queue.test.ts`               | In the normal-input-while-running and `/goal` scenarios kind was expected as `text`, but was `turn-steer`.                                                      |
| `conversation-session-tool-actions.test.ts`                | No matching tool call block `toolu_e2e_read_action_guard` was found.                                                                   |
