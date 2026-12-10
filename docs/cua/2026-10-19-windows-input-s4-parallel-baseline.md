# S4.0 Parallel Experiment Infrastructure and Pre-unlock Baseline (2026-10-19)

> Status: executed. Corresponds to S4 plan §6 / §9 S4.0 row (kind=parallel runner + P1-P8 +
> pre-unlock busy comparison data). runner:
> `packages/spark-cua/scripts/windows-harness-parallel-experiments.mjs`
> (unit test `test/matrix/parallel-lib.test.ts`, opt-in `SPARK_CUA_HARNESS_E2E=1`,
> targeted `SPARK_CUA_PARALLEL_FILTER=P1,P3`).

## Baseline Conclusions (Stably Reproduced Across Three Consecutive Runs)

| Case | stage | gating | Result | Notes |
| ---- | ----- | ------ | ---- | ---- |
| P1 two windows concurrent background right-click | S4.1 | no | pass | both delivered, both path=post_message, zero focus violations |
| P2 same window concurrent double-click ×2 | S4.1 | no | pass | clicks exactly +2, no double-click split, no busy rejection |
| P3 background PostMessage + foreground upgrade concurrent | S4.1 | no | pass | both delivered; background arm has zero focus events |
| P4 WM_CHAR typing + other-window click concurrent | S4.2 | no | FAIL (text_not_landed) | expected red: type(event) currently only has the foreground path, turns green once the S4.2 middle tier lands (anchor) |
| P5 dual paste concurrent (in-process) | now | yes | pass | completes serially, both reads confirmed, no pasteboard_changed_during_paste false positive |
| P6 same Helper two sessions parallel element click | now | yes | pass | Goal_2 main path witnessed end to end (both ax delivered, zero busy) |
| P7 two windows concurrent UIA element click (single session, two arms) | now | yes | pass | anchor that pattern calls are parallel without the latch (regression witness of v3 leaving single-flight) |
| P8 same window concurrent element (AX) + coordinate (PostMessage) click | S4.1 | no | pass | counter/clicks each exactly +1, two channels interleave with no lost action |

**busyTotal = 0 (all cases, all rounds)**.

## Empirical Correction to the S4.1 Unlocking

Plan §6's expectation "burst-level try_lock → busy rejection is the control group" did not hold: three full rounds
(including the same-window double-click collision) had zero busy. Mechanism:

- `ExecutePostMessageClick` runs on `PostMessageClickWorker` (the Napi AsyncWorker
  thread pool), so the two arms naturally enter the critical section in parallel;
- a single burst lasts ~300ms in total (35ms dwell ×2 + 80ms gap + settle), so the arms can
  only collide when started at almost the same moment; scheduling jitter alone was enough to stagger them.

Implications (written into S4.1 design input, not changing the unlocking direction):

1. The benefit of unlocking (g_sendInputMutex + per-root queue) is corrected from "eliminating
   frequent busy rejections" to "eliminating the remaining occasional lock-collision surface + semantic correctness (same-window burst interleaving protection)" -
   P2's no-double-click-split also held under luckily staggered scheduling; the per-root queue turns it from "scheduling
   luck" into a "structural guarantee".
2. g_inputSequenceMutex's try_lock semantics (reject on collision) at the PostMessage layer
   was never observed firing in tests - empirical reinforcement that removing it poses no behavior-regression risk.

## Evidence Infrastructure (Delivered This Round)

- the runner reuses the matrix chain (startHelper/attachMcpSession/callTool/spawnHarness
  exported from baseline, single source of truth);
- dual MCP sessions (P6 form = permanent infrastructure): concurrent arms each hold an independent client, broker traces
  are isolated per session, delivery attribution has no cross-over;
- focus watcher reuse: the background arm's posture (sentinel foreground) + target-pid events inside the attempt window
  count as violations; attemptStart is narrowed to the concurrent dispatch segment (the arms factory is the preparation segment - it once included
  the factory-period window and misjudged the fixture's own display activation as a P1 violation, corrected after two false-red rounds);
- helper stderr structured diagnostics (paste_provided*) go into the evidence sidecar - P5-class timeouts'
  only runtime forensics channel;
- the winforms fixture gains `CUA_E2E_WINDOW_X/Y` position offsets: when two instances are fixed at (4,4) and fully
  overlap, the z-order top window consumes each other's coordinate clicks (P1 forensics disproved the overlap form), so the second
  instance is offset by 680px; the matrix baseline does not pass this variable and behavior is unchanged.

## Troubleshooting Record (Two Real Root Causes, Both Fixed on the runner/fixture Side)

1. **P5 order dependency (P3→P5 stably reproduces fail)**: P3's event left-click pinned window B's
   ActiveControl on the button; a WinForms background window's `Control.Focus()` does not update
   ActiveControl (driven by foreground focus events), so P5's background PostMessage focus could not override it;
   when the paste gate re-activated window B it restored the old ActiveControl, and ctrl+v landed in the button
   (reads=0 / paste_count=0). Fix: P5's preceding focus changed to strategy=event, a real
   foreground left-click - paste itself is foreground-upgrade semantics, and a preceding foreground focus matches the tested
   behavior. This is not a product defect: in the real chain the focus before paste is likewise a foreground action.
2. **Occasional missing image in with-image observations (image_size=null)**: coordinate_setup's
   include_screenshot observation occasionally carries no frame (a known boundary family of the observation layer), so coordinate resolution
   lands null directly → the tool argument validation blows up. Fix: coordinateForPid aligns with the matrix's two-stage
   retry + bind frame fallback.
