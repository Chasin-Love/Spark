# Layout Cost of the Left and Right Sidebar Toggles

## Scope and Constraints

Optimize the expand and collapse of the workspace left navigation and the right Side Pane. Entry points, tab ownership, width memory, keyboard operation and content lifecycle follow the existing contracts. Phones keep using drawers. The bottom terminal reuses the same size control hook and is included in regression.

The left and right sidebars must keep the original 200ms ease-out expand and collapse animation: left width + opacity, right flex-grow + opacity. The main conversation area changes continuously with the sidebar size, and must not be replaced by an instant size switch, opacity only, or clipped reveal. The "size lands directly" policy of 2026-11-02 is withdrawn; interaction equivalence is the premise of performance optimization.

The right size transition is enabled only on explicit toggles, and temporary styles are cleaned up after the animation ends or is canceled; dragging and native window resize that does not trigger the auto-collapse policy do not use the size animation; the existing auto-collapse triggered by a too-narrow window still counts as a toggle and does not change the original policy. Right content keeps its expanded width during the toggle, avoiding Tabs / Browser / Terminal being compressed frame by frame and wrapping before fading out. The temporary width belongs only to the animation display layer, does not copy toggle business state, and no timeout decides completion. A quick reverse continues from the current interpolated size, and the final state follows the last toggle.

Keep existing optimizations unrelated to the sidebar toggle such as the project tree memo, stable callbacks and the title bar. The greeting font-size fit before paint stays in effect, and the RAF → React font-size state chain must not be restored. With reduced motion it converges directly; full-view content positioning, phone drawer transform / stacking layout and the Browser screenshot surface are not affected by the temporary width.

```text
Button / shortcut / tool open → useAppPanels (existing toggle owner)
                              ↓
                shell commits target size and visibility
                   ├─ Left: width + opacity transition 200ms
                   ├─ Right: Panel size + opacity transition 200ms
                   │         └─ Animation done / canceled → release temporary content width
                   └─ Phone: existing drawer transform
Input box: ResizeObserver → fit font size before paint (original debounce fix kept)
```

Panel commands must still run after the library registration constraints; the old frame callback is canceled, and for a quick reverse the last toggle wins. The first visible mount must not overwrite the saved width. Collapsing and opening must not rebuild existing tabs or terminals.

Layout regression requires the draft projection to be ready as a precondition. Scope backfill and panel preference sync while cold-start prewarm has not completed are separate state paths and do not count as this performance coverage; tests should wait for `data-session-lifecycle=ready` and a non-empty projection sequence number, and not use a fixed delay in place of the init signal.

## Repeatable Acceptance

### Rich Content Conversation (STF05–07)

During the continuous sidebar size animation, Markdown tables directly follow the current available width, and must not start another size transition for each frame's target width. When the user actively expands or collapses a table scroll area the original size animation is still kept. Table horizontal scroll, left/right borrowing, sticky scrollbar, copy, download and preview capabilities do not change. Size notifications are batched, and size changes must not unconditionally drive the toolbar to re-render.

The timeline is still responsible for virtual row heights and scroll anchors. The existing semantics of bottom follow, user reading off the bottom and search positioning are kept, and the frame rate must not be raised by freezing the body, turning off wrapping or deferring position correction until the animation ends. Synchronous commit is used only for height commit barriers that are really necessary, and the existing anti-jump barrier must not be deleted directly.

Implementation constraints: ordinary tables follow the frame by CSS percentage; the enhanced mode keeps the borrow geometry computation. Only the table mode button enables the temporary size transition, cleaned up on real animation completion or cancel; outer size change, horizontal borrowing and unmount end that transition. The scrollbar thumb geometry updates only the matching node, and the toolbar changes only with mode, language and action callbacks. Size measurement reuses the same set of root/frame/viewport/table observers, avoiding duplicate notifications.

```text
Sidebar per-frame size → table follows current width → the same observer set updates scroll range and shadow
            → timeline measures height → compare with the last committed row heights, coordinates, total height
                          ├─ Differs: commit geometry synchronously → correct by existing scroll ownership
                          └─ No difference: skip the synchronous React commit
Table mode button → temporary 200ms size animation → done / canceled / external resize → clean up
```

The comparison baseline must be the committed DOM geometry; the virtual list cache may change early, and the pre-paint commit barrier must not be deleted by comparing only the cache. When the user is off the bottom the existing reading position logic still holds scroll ownership.

| ID    | Setup / Action                                                     | Assertions                                                                                                                   |
| ----- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| STF05 | Open a long conversation with at least 7 tables from an isolated persisted copy, and expand/collapse the left and right sidebars | The original size animation exists; tables follow the size without a stacked catch-up transition; final size correct; body and table instances kept; record frame intervals, main thread long tasks and style/layout time |
| STF06 | Same conversation, bottom follow / off-bottom reading, quick reverse toggles, dragging; table actively expanded/collapsed | Follow state and reading position correct; final state of reverse operations correct; table own animation, scroll range and scrollbar still usable |
| STF07 | Production build, same conversation copy, window, theme and operations, A/B alternating at least 5 rounds each | Data source and build verifiable; record per-round errors and actual table count; report median and range; trace recording overhead is not counted as production performance |

Formal entry: `packages/desktop/test/e2e/ui-shell/navigation/sidebar-rich-content-performance.test.ts`. The default deterministic rich-content fixture is for regression only; a real performance comparison must explicitly provide a locally exported read-only copy of the conversation. The original body is not committed, and evidence registers only the digest hash, message/table counts and metrics. The original conversation takes no part in writes. STF01–04, DGJ01–03, table layout/enhanced scroll and timeline resize cases together protect the existing interaction. Manually reviewed and promoted on 2026-11-10; the two formal replay rounds of the fixed fixture are in the [promotion list](../testing/e2e-business-scenarios.md#2026-11-10-人工复核与转正回放), the pass record of the old plain-text load must not be reused, and the fixed fixture result must not be taken as a real performance comparison.

The following cases are accepted, and the formal entry is `packages/desktop/test/e2e/ui-shell/navigation/sidebar-toggle-performance.test.ts`.

| ID    | Setup / Action                                                      | Assertions                                                                                        |
| ----- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| STF01 | Empty draft, left expand/collapse, first open of the right, toggle with both sides present | Both expand and collapse have continuous intermediate widths and reach the target after 200ms ease-out; original DOM kept |
| STF02 | Right already has terminal / Browser; collapse/restore; toggle left in full view; quick reverse toggles | Original tab ids kept; content not compressed or wrapped during the transition; width restored; quick reverse stays continuous and the last operation wins |
| STF03 | Attach an 800-line synthetic text load inside the conversation frame of the real shell, then toggle the left and right sidebars | The same load records frame intervals, width changes, CDP layout/style counts and time; the synthetic load is not taken as a real long conversation |
| STF04 | 1400px light Chinese, 1000px dark English; drag, full view and phone drawer regression | Drag / window resize not crossing the auto-collapse threshold produces no size transition; full view and phone keep original behavior; converges directly with reduced motion |

Performance sampling runs inside the isolated Electron E2E of the production renderer; STF01–04 use a fixed 500ms window and STF05–07 a fixed 1000ms window. The sampling data is for same-device before/after comparison; deterministic assertions check the animation exists, direction, duration, final size and lifecycle cleanup; forbidding intermediate widths must not be a pass condition. The frame rate has no hard threshold that depends on machine speed. The initial build may use `SPARK_SIDEBAR_PERF_RECORD_ONLY=1` to collect a negative control, and this mode must not be recorded as a regression pass. Platform, load and unverified scope are recorded with the run evidence.

## Rich Content Production Build Comparison (2026-11-05)

A is `75e035372d037cb15cbe82c9e2d719ad90610392`; B is this implementation. macOS arm64 / Apple M1 Max, Electron 44.7.0 / Chromium 152, production renderer (E2E store bridge enabled, DEV/react-scan not enabled), 1400 × 900, light Chinese. Both versions use the same dependency install and CLI artifacts, A1/B1…A5/B5 run alternately, restarting the isolated app each time. One round of right pane toggling is run first as warm-up, then 6 actions are run, each sampled for 1000ms; the main metrics below are the sum of CDP `TaskDuration` over the 6 sampling windows, not the wait time for opening the panel. No trace was recorded, so profiler overhead does not enter the comparison.

The real conversation was exported read-only, keeping 12 messages and 22 parts, imported into an isolated HOME before launch, and shows 7 tables through the actual history load chain. Copy SHA-256: `5514ee90bfb5820e6412990fe5848bb65a57333d6fe5aa21d2896a2d259cbe32`. The original body is not committed. The source digests of the 10 rounds are consistent, the actual tables are all 7, and exit codes are all 0; A uses record-only and only skips the assertion that extra table transitions are 0, and is not recorded as a fix regression pass.

| Per-round total metric | A median (range) | B median (range) |
| ------------------ | ----------------------- | -------------------- |
| Main thread work / ms    | 1220.6（1126.3–1267.9） | 947.7（928.6–972.3） |
| Style calculation / ms      | 234.2（201.9–242.8）    | 189.0（184.5–191.8） |
| Layout / ms          | 103.9（102.2–112.1）    | 106.1（102.9–112.8） |
| Layout count        | 239.0（237.0–242.0）    | 475.0（470.0–484.0） |
| Extra table size transitions | 735.0（728.0–735.0）    | 0.0（0.0–0.0）       |

The main thread work median is reduced by **22.4%**, with the 5 pairs each reduced by 15.9%–26.8%; style calculation is reduced by **19.3%**. Total layout time is roughly flat and the count increased, so it cannot be claimed that reflow count decreased. The frame interval P95 median over the 30 action samples is 17.5ms in both versions, and no long task ≥50ms was observed in either; this run did not prove an FPS improvement. All optimized-version samples still have the 200ms size animation and multiple continuous intermediate widths, extra table catch-up transitions are 0, and the body DOM and bottom follow are kept. The machine was running other tasks at the same time, with the 1-minute load average at start of 13.10–62.71; all rounds are kept, and no SLA is extrapolated to an exclusive machine or other loads.

| Action sampling window main thread work / ms | A median (range)     | B median (range)     |
| ------------------------- | -------------------- | -------------------- |
| Left collapse                  | 185.5（167.8–202.7） | 143.8（120.7–144.9） |
| Left expand                  | 142.1（135.9–152.8） | 110.8（106.6–130.9） |
| Right expand                  | 239.7（223.5–244.2） | 181.1（163.1–192.7） |
| Collapse left with right open        | 223.9（190.2–225.5） | 164.7（163.0–176.6） |
| Expand left with right open        | 238.6（227.6–259.7） | 177.2（167.3–191.6） |
| Right collapse                  | 188.0（177.4–207.8） | 164.3（158.5–181.5） |

The evidence is all under `packages/desktop/.e2e-artifacts/`; the summary is `sidebar-rich-comparison-20261105/comparison.json`, with build file hashes, per-round load and the comparison script attached.

| Round | A artifact                                              | B artifact                                              |
| ---- | ------------------------------------------------------- | ------------------------------------------------------- |
| 1    | `desktop-e2e-20261105121855479-p57363-edcfd6c59a473e41` | `desktop-e2e-20261105121953293-p67974-bba0c07b76bc16e7` |
| 2    | `desktop-e2e-20261105122048391-p71409-016810cd86b783f8` | `desktop-e2e-20261105122200785-p74901-46a13ae7888961cc` |
| 3    | `desktop-e2e-20261105122251566-p77026-5bb129295c2dcae6` | `desktop-e2e-20261105122343445-p79684-94eec52c5284f325` |
| 4    | `desktop-e2e-20261105122432219-p81212-f2e99f7980b7c4c2` | `desktop-e2e-20261105122519542-p82107-c459186a94b24e34` |
| 5    | `desktop-e2e-20261105122603675-p87339-1db06401a3af068a` | `desktop-e2e-20261105122650569-p89255-2a9f7ff6ad38bbb9` |

The negative control `desktop-e2e-20261105120334720-p121-17eec9618444a855` was rejected by the new assertion on the original build: the first action showed 133 extra table size transitions, where 0 is expected. The 5 rounds of B all pass bottom follow, off-bottom reading and quick reverse; the other table, input, tab, drag, full view and shared component regressions are in the [coverage matrix](../testing/side-pane-tabs-e2e-coverage-matrix.md). Not verified: native Windows/Linux, real phone remote control, release installers and larger table loads.

The formal entry uses the default replay; the real comparison additionally provides `SPARK_SIDEBAR_HISTORY_SNAPSHOT`, whose value is the local conversation copy JSON path, and when not provided the synthetic fixture is used and does not count toward real performance results. Both A/B are built with `VITE_SPARK_E2E_STORE_BRIDGE=1 pnpm --filter @spark/desktop build:no-runtime-assets` and run the same `sidebar-rich-content-performance.test.ts` in turn; A uses `SPARK_SIDEBAR_PERF_RECORD_ONLY=1`, and B turns that switch off.

## Historical Run Evidence (2026-11-02, instant-size-switch policy withdrawn)

The following performance comparison was taken from the original development baseline; when released to staging only this performance commit was ported, without other commits of the original branch such as the sidebar hover preview. The re-verification of the staging baseline is recorded separately in the coverage matrix.

macOS Electron, production renderer, 1400 × 900, light Chinese, 800 lines of synthetic text in the real shell. Each action sampled for 500ms and run once; the table below is the layout workload on the same device and cannot be converted to an FPS improvement of a real long conversation.

| Action               | Layout count / total time before | Layout count / total time after |
| ------------------ | --------------------------- | --------------------------- |
| Left collapse           | 20 / 34.76ms                | 2 / 2.26ms                  |
| Left expand           | 19 / 36.51ms                | 2 / 3.63ms                  |
| Right expand           | 17 / 39.01ms                | 4 / 12.09ms                 |
| Right collapse           | 16 / 49.02ms                | 2 / 7.98ms                  |
| Collapse left with right open | 20 / 50.06ms                | 2 / 5.14ms                  |
| Expand left with right open | 20 / 50.75ms                | 2 / 4.67ms                  |

Before the change a single action usually had 11–13 intermediate width changes, and after the change the above scenarios had 0–1. The frame interval P95 was mostly around 17ms in both versions; this machine did not prove a multiplied frame rate. This data comes from the non-equivalent interaction after removing the size animation, and cannot be taken as a performance gain while keeping the original experience; since 2026-11-05 it is no longer an acceptance target.

The evidence directory is under `packages/desktop/.e2e-artifacts/`:

- Before the change: `desktop-e2e-20261102095234418-p23517-e3244b0addb1d0a2`, record-only negative control.
- After the change: `desktop-e2e-20261102100025431-p47950-a12eb481c8c926f6`, 40 action samples; `sidebar-performance.json`, `comparison.json` and dual-theme screenshots.
- Assertion that the left column is still floating after adding toggling in full view: `desktop-e2e-20261102100814725-p55068-e2a6d5cff04952ce`, passed.
- Final performance and tab/drag regression: `desktop-e2e-20261102101504827-p66493-20a5aa6a24a39b0b`, performance candidate passed (40 samples, including bottom terminal restore), tab/drag 10 passed, 1 skipped under a Windows condition; full view final `desktop-e2e-20261102102024512-p79752-961de5b73403c715`, 7/7 passed.
- Shared Side Pane browser acceptance of 1200px English light / 390px Chinese dark passed; logs and screenshots are saved in `mobile-browser/` of the after-change directory. The phone path uses a service fixture and cannot represent real device remote control.

Not verified: native Windows/Linux, real phone remote control, real streaming long conversations, and the frame rate of the first parse of heavy content such as Office. These historical results do not cover the restored size animation, nor do they mean the initialization cost of each tool has been eliminated. The interaction regression status follows the [coverage matrix](../testing/side-pane-tabs-e2e-coverage-matrix.md).
