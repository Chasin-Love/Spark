# Conversation Rendering Performance (current facts)

The V4 rendering boundary is `snapshot.rows.window`, not the legacy `messages[]`.

```text
rows.window
  -> buildConversationTurnRenderUnits
  -> ConversationTurnGroup
  -> virtualizer visible range
  -> ConversationRowView
```

- `ConversationProjectionStore` updates rows/window by delta; unchanged rows should keep stable references.
- `ConversationTimeline` uses `@tanstack/react-virtual`, dynamic measurement and overscan, rendering only visible turns.
- Streaming row height changes are reflowed by measurement; follow-bottom is UI state and is not written into the projection.
- Performance optimization must not merge different seqs, drop row actions, break terminal snapshot consistency, or make the renderer maintain a second message array.

Main entries: `packages/ui/src/v4/ConversationTimeline.tsx`, `ConversationRowView.tsx`, `ConversationProjectionStore.ts`.

## Update isolation contract (2026-10-26)

Closes off the message, draft, directory and navigation propagation paths confirmed by the local automation profile, without changing protocol, message owner, send or persistence semantics.

### Propagation boundaries of drafts, sidebar and navigation

- The editor still owns the current input; ordinary autosave writes persistence with the existing staged content and scope/incarnation, and does not publish a whole-page config update. Explicit replacement, send admission/failure recovery and scope migration keep notifying consumers; a mode switch must merge the latest input. Persistence reads the latest grouping intent of the same draftFocusVersion, and after a grouping row closes, an old save callback must not restore the assignment; across lifecycles the original scope's assignment stays frozen. Trading no-rerender for draft loss or old callbacks writing into a new session is forbidden.
- The directory is still subscribed by the same ProjectDirectoryProvider. A pane that only calls create/refresh commands does not subscribe to the task tree; the workspace selector only subscribes to projects, devices and availability. Project rename, order and online status must still update immediately.
- Task activity in the grouped list updates only the affected row. Row actions keep stable references and read the most recently committed display tree at execution time; move, archive, unread, rename and drag semantics are unchanged. The sorting Context's project identity set updates only when membership or order changes. On first admission or when switching the current task, a row receives only whether it is selected, not the global activeTaskId; only the old and new selected rows update.
- Navigation previews are reused by turn raw input, and the cache keeps only the current window; body, real query, run state, language and position changes must invalidate the corresponding result. hover/focus updates only the entries whose visual state actually changed, and does not execute every HoverCard.
- An explicit navigation request from a long-history find first locates the virtual window, then centers on the mounted Range; even a single-hit wraparound must re-mount the off-window target, not rely on a highlight effect alone. A virtual unit is a whole turn of messages, and pre-mounting is limited to two turns before and after, avoiding long bodies amplifying the eight-turn overscan into large amounts of invisible Markdown and measurement work. Verify measurement and mount cost with a Scan-free CPU profile. Keep the match count, current hit, first-hit centering, previous/next item and clear recovery; do not claim it fixed by only hiding long tasks or delaying results.

```mermaid
flowchart LR
  input[editor input] --> staged[existing scope draft buffer] --> persist[persistence]
  config[explicit config and send settlement] --> pane[SessionPane]
  directory[sole directory owner] --> tasks[task activity consumers]
  directory --> projects[project and device consumers]
  directory --> commands[stable command entry]
  units[turn derived] --> preview[per-turn preview] --> item[changed nav items]
```

Acceptance RRI05-08: navigation update and hover isolation, project/group activity isolation, draft save and switch/send, long-history search. Use real browser components and full Electron; record the failure baseline first, then record necessary updates and unrelated updates, and collect timing separately for the normal build. Candidates stay pending.

```mermaid
flowchart LR
  frame[message frame] --> projection[ConversationProjectionStore]
  projection --> workflow[related Workflow raw rows]
  workflow --> joins[Workflow join tables and row context]
  projection --> turns[derived from per-turn raw rows]
  clock[run clock] --> active[active turn]
  turns --> history[unchanged historical turns reuse derived results]
  turns --> active
  pins[plugin pin state] --> session[pin snapshot of the current session]
  session --> turns
  highspeed[Highspeed store] --> scope[current session or command and associated card]
  scope --> consumer[corresponding pane or turn]
  find[find result report] --> equal[same query and index keep prior state]
```

- Workflow joins depend only on creation, revision, gap-filling, save tools and launch metadata rows. Ordinary text/reasoning/other tool updates do not invalidate existing join tables; changes to a related row's state, input, graph, order or removal must update the result, including non-empty joins.
- The turn derived cache keeps only the current window. Raw rows (including hidden rows and header), terminal controls, the plugin's actual pin decision or position changes must invalidate it; the clock only invalidates the running turn. The cache can be dropped at any time and must not become a second message state. The footer's same-card merging, expiry and Bot preparation messages are still computed from the current input.
- Completed turns do not receive the per-second `nowMs`; running-turn timing and Highspeed expiry catch-up keep working.
- A find's passive report keeps state identity when query/index are the same; explicit previous/next navigation increments navigationRequestId even on a single-hit wraparound.
- Plugin pin state reads an immutable snapshot per session. Highspeed consumers read the current command/session and all records and TPS of the associated card; same-card cross-session statistics, completion, hydration, deletion, eviction and persistence notifications must not be lost.

Regression RRI01-04 uses real React components and a browser, recording commits, visible body and necessary state changes; the full app is double-checked with an isolated WDIO/CDP profile. Rendering work and frame timing are reported separately, re-checked with Scan off, and fixed machine-timing thresholds do not replace business assertions. Candidates stay manual-review/pending; phone layout verification does not represent remote transport verification.

### This verification

2026-10-26, macOS local pinned build: RRI01-04 passed 4 browser acceptance groups of desktop/phone layout × light/dark theme. Full Electron's 32 controlled updates cover 4/30/120 turns, tail window/full window, body/reasoning/tools/usage, background pinning, clock, duplicate frames and no-change notifications; schema validation passed for 336 injected protocol frames and 497 frames including the real path. The counting probe's necessary updates, extra updates and memo-skip positive and negative cases pass.

| Same input | Before fix | After fix |
| --------------------------------------------------- | --------------------------------- | --------------------- |
| 30-turn history, 20 body updates: row / turn / App executions | 440 / 231 / 21 | 20 / 21 / 0 |
| 4-turn history, full real streaming: row / turn / App executions | 424 / 190-194 / 46-47 (2 baselines) | 59 / 46 / 8-9 (3 runs) |

The real path also verifies the Read tool, foreground/background task switching, exact final-body equality, unchanged historical rows and draft clearing. After removing Scan, React hooks and state probes, the normal build had no long tasks in three runs; RAF interval P95 went from the 17.4-17.6ms baseline to 17.5-17.6ms, with overlapping samples, so no perceivable latency improvement can be claimed from this. Rendering-work reduction and business correctness are verified separately.

Repeatable repo regression: `node --test packages/ui/test/browser/manual-review/pending/message-render-isolation.test.mjs`. Screenshots and counts are written to `packages/desktop/.e2e-artifacts/message-render-isolation/`. The engineering affected-test selection is 0 items and is not counted as engineering tests passing; typecheck, lint, architecture and changed-file format checks are recorded separately. Windows/Linux whole-machine and real phone remote transport are not covered; the candidate stays pending.

Message-find dedup is placed only at the App's passive hit-report entry; the shared selection/navigation conversion stays unchanged. In the final normal build, single-hit first locate, next, previous, Enter and Shift+Enter all pass. The additionally run message/file-change combination case fails at the file-change first locate (hit 1/1, but scrollTop=0); an isolated build with only the dedup reverted still fails at the same position. This combination case is not counted as passing, and the independent file-change locate problem is not part of this message-flow fix; GitPane was not modified.

### 2026-10-27: draft, directory, navigation regression

RRI05-07 uses browser replay with real components and keeps positive cases of necessary updates: draft switch/mode change/send transaction, project rename, task selection reading the latest unreadAt, navigation history revision and pruning. The related scenarios pass across desktop/phone layouts and light/dark themes; RRI01-04 and the existing SPT03/SPT06 regress together, 22 scenarios in total. The first parallel replay's Vite cache conflict was fixed with independent cache isolation; one SPT03 cold-start load timeout passed on a standalone rerun. The newly added selection-toggle assertion failed before the fix and passes after it in all four layout/theme combinations.

- Full Electron, 6 real inputs 450ms apart with autosave: SessionPane executions 6→0, Timeline executions 17→0, draft empty-state executions 6→0. The editor still updates, and the persisted body stays consistent with the sent content.
- 44 projects, 6 task activities: only the owning project updates; the grouped view's 8 unrelated task rows, directory command consumers and workspace selector all have 0 extra executions. Project rename still updates the selector, and current-task switch still updates the selected row.
- Thousand-turn navigation, 10 off-screen tail-turn updates: mounted historical HoverCards execute 0 times; moving hover to an adjacent item executes only the 4 visually changed items. The overall visual toggle on hover enter/leave is kept.
- After a long-history single hit leaves the virtual window, the old implementation's Enter evidence was scrollTop=0, Range=null. The explicit request now drives both the virtual window and the highlight locate; the normal build verifies first locate, Enter/Shift+Enter wraparound and hit 1/1.

Repeatable entry: `node --test --test-concurrency=1 packages/ui/test/browser/manual-review/pending/message-render-isolation.test.mjs packages/ui/test/browser/manual-review/pending/new-task-rendering.test.mjs packages/ui/test/browser/manual-review/pending/render-boundaries.test.mjs`. Screenshots and counts are saved in `.e2e-artifacts/message-render-isolation`, `new-task-rendering` and `render-boundaries`; PERF04 keeps the full Electron profile; this round's raw CPU profiles, sampling summaries and rendering records are saved in `.e2e-artifacts/render-boundaries/runtime-20261027/`. New candidates stay pending; this evidence does not represent Windows/Linux whole-machine or real phone transport acceptance.

Normal-build thousand-turn pinned scenario single comparison: the search max long task dropped from 775ms to 460ms; layout-read CPU self-time dropped from 343.1ms to 281.8ms, with the target window keeping 6 actual turns. The first search still has long tasks, and this part cannot be recorded as fully eliminated. Counting-probe and Scan-off timings are collected separately; a single local comparison does not represent a stable latency ratio on user devices.

Full Electron passes 4 specs: PERF04, composer-draft-switching, v4-turn-navigator and v4-scroll, verifying final body, draft/attachment recovery, navigation preview/jump, history position recovery, streaming not grabbing scroll, and back-to-bottom. Type check (including E2E), lint, architecture check and fixture contract pass separately; the engineering affected-test selection is 0 items and is not counted as engineering tests passing.

The task-grouping 6 full-Electron scenarios also pass: reload/cancel empty group, first send inside a group, move/pin/archive recovery, cancel while organization registration is pending, whole-group drag, and a thousand-row virtual list. The in-group draft-close regression once exposed the old persistence closure restoring a cleared assignment, fixed by reading the organization intent live within the same lifecycle, with new browser positive and negative cases. This spec's thousand-row seeding requires explicitly setting an independent `SPARK_E2E_HOME_DIR` whose basename starts with `.e2e-home-`; the default `.e2e-home` does not satisfy its anti-miswrite check.

### Search jump and index contract (2026-10-27)

Search coarse positioning is only responsible for bringing the target turn into the virtual window, and does not create a persistent scroll task tracking the turn start; after measured sizes commit, the real hit Range centers immediately, without a smooth animation that measurement compensation would cancel. A width change may push the coarse-positioned target off-window again; only unfinished requests re-coarse-position as the mount window and measurement commits arrive, ending once in place, and are not pulled back when the user scrolls away afterward. Row heights still come from the existing ResizeObserver, and same-batch compensation compares item and virtualizer snapshots of the same coordinates; the already-accumulated native scrollTop must not be mixed with old item coordinates. Otherwise rows after the target are also judged above the viewport and unrelated turns get mounted by mistake. Keep the existing user scroll rights, history position recovery, width change and streaming stick-to-bottom semantics.

CR-01: `Range=null` cannot be equated with the target being unmounted. A source index may hit Markdown markup or a link address, and the rendered text node has no corresponding content. Both in-conversation find and history search-result jumps must distinguish whether the target row is mounted: when unmounted, coarse positioning may continue; once mounted and layout confirmed, this positioning ends whether or not a Range can be created. Center only when there is a Range, and scroll no more without one; a history search result without a highlight directly reports the request finished. Later user scrolling or window changes must not restart a finished request; a new explicit navigation request may still locate again. Does not change the source match count or search semantics.

```mermaid
flowchart LR
  find[explicit find request] --> offset[virtual list estimated position]
  offset --> once[native coarse positioning]
  once --> mount[mount target window]
  mount --> size[ResizeObserver measured size]
  size --> adjust[same-batch coordinate compensation]
  adjust --> measured[width settle done and mounted row sizes match measured]
  measured --> hit[real hit Range centered]
  hit --> done[this positioning ends]
  measured --> unrenderable[target mounted but no matching text Range]
  unrenderable --> done
  measured --> missing[unfinished request target leaves window again]
  missing --> offset
```

The regression follows RRI08/PERF04: record the failure-timing baseline of the off-window first search first, then check the normal build's long tasks, CPU and Chromium Layout events. First search, single-hit wraparound, multi-hit switching, width change, history scroll recovery and streaming scroll rights must all be kept. The performance budget is set by the independently replayed `SPARK_E2E_SEARCH_LONG_TASK_BUDGET_MS`, and Scan diagnostics do not participate in timing judgment.

RRI08's CR-01 browser regression uses the production find hook, production index, real Streamdown and the virtual list, covering source hits on Markdown markup and link targets. It asserts `scrollTop` holds after manual scrolling and coarse-position call count does not grow, with positive cases that off-screen visible text can still be located/highlighted and new requests can still jump again; both search entries cover desktop/phone layouts and light/dark themes.

CR-01 verification: before the fix all 16 no-Range negative cases failed (manual scroll 900→0, coarse-position calls 2→4), and the 8 unmounted positive cases passed; after the fix the 24 new scenarios and the original 10 browser scenarios all pass. Full Electron PERF04 and v4-scroll pass; after searching Markdown markup/link addresses in a thousand-turn history, scrolling stays 850760→850760 with no pull-back. Type check (including E2E), lint, architecture and fixture checks pass; lint keeps 172 pre-existing warnings, and the engineering affected-test selection is 0 items, not executed. Before/after screenshots, positions and call counts are recorded in `.e2e-artifacts/render-boundaries/cr01/`. This evidence covers local macOS and browser layouts, and does not represent Windows/Linux or real phone transport acceptance.

The search code-comment projection must first decide whether a complete candidate exists, then scan the Markdown code protected regions; with no candidate the result equals the original text, literals in code examples stay searchable, and genuinely hidden comment bodies are not searchable. The historical hit cache validates by immutable turn projection identity, not only the turn key; the match count updates immediately after body revision and pruning. RRI08 browser scenarios cover plain text, real comments, code protected regions and same-key historical revisions.

Unknown turns use one screen height as a conservative mount budget, and known turns still use their own measurement cache; a fixed initial value is used only when the scroll container does not exist yet. No new size state is introduced; only the virtual window budget changes, and real row heights do not change.

When typing a search term continuously, the body projection and lowercase conversion are reused by immutable row object and the comment-projection switch; only the current query's matching re-executes. The cache is held by weak reference from the find hook instance and does not extend the historical window's lifetime; an empty query only counts rows and does not scan bodies. Body revision, new streaming rows and projection-switch changes must invalidate it.

When highlighting a batch of hits, only mounted rows are parsed; a row's DOM text is traversed only once, then Ranges are taken by rowMatchIndex. Many same-word hits must not re-traverse the whole row per match, and off-screen matches must not repeatedly query the DOM.

Precise positioning must wait for the existing width-settle lifecycle to end. Measurement compensation is paused meanwhile, and marking positioning complete too early lets newly mounted buffer rows above push the hit out of the viewport. The width owner publishes the measurement commit in the original convergence callback; find consumes that commit without building another delay or width state.

In this round's pinned thousand-turn scenario with Scan off, the first-search max long task dropped from the 383ms failure baseline to a final 78ms, passing the explicit 80ms budget; it still exceeds the Long Tasks 50ms definition, so long tasks are not declared fully eliminated. The independent diagnostic trace's Layout events dropped from 43 occurrences totaling 232.289ms to 22 occurrences totaling 57.386ms; sampling and normal-build timings are saved separately, and a single-machine ratio cannot be taken as a latency promise for user devices. The 301 same-word-hit browser negative case originally did 304 text traversals, and after the fix both desktop/phone layout × light/dark theme do 2.

Full Electron finally passes the three specs PERF04, v4-scroll and v4-turn-navigator; it also passes a PERF04 that shrinks to 480px after a wide-screen load, covering width re-measurement, multi-hit switching, single-hit off-window wraparound and not grabbing scroll after positioning completes. That width scenario failed before the fix with count 1/11 and Range=null, and with the hit pushed out of the viewport by buffer-row measurement after centering. The 430px browser layout passes, and the Electron minimum window is 480px; real phone transport or Windows/Linux whole-machine verification is not claimed. Browser RRI01-05 and RRI07-08 pass, 14 scenarios in total; typecheck (including E2E), lint, architecture and fixture contract pass, and lint keeps 172 pre-existing warnings. The engineering affected-test selection is 0 items, and no engineering tests were run. New candidates stay pending.

This round's raw traces, CPU profiles, failure baselines, final acceptance records and manifest are saved in `packages/desktop/.e2e-artifacts/render-boundaries/search-runtime-20261027/` and are not committed to source. Follow the browser entries and PERF04 above; set `SPARK_E2E_SEARCH_VIEWPORT_WIDTH=480` to re-check the width change, and set `SPARK_E2E_SEARCH_LONG_TASK_BUDGET_MS=80` to independently re-check the local first-search budget.
