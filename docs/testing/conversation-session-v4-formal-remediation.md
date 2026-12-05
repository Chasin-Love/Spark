# V4 Conversation Formal Replay Remediation

## Background and evidence

On 2026-07-11, the first desktop non-Docker replay ran with a non-recursive formal glob and a strict provider pool:

- formal specs: 29; actual workers: 29; `manual-review/pending`: 0.
- provider fixtures: `common.json` + 29 case-local fixtures; no `provider-basic` or tool-cross fallback loaded.
- run id：`task6-strict-20260711`。
- Result: 34 tests, 20 passed, 14 failed; 15 specs fully green, 14 specs with at least one failure.

These 14 failures are not demoted back to pending, and are not turned green by raising timeouts, pinning English copy, or restoring the legacy shared fixture. They remain the formal contract and, after fixing by the root-cause groups below, the strict batch is re-executed.

## Unified authority boundaries

```text
CLI / V4 snapshot authority
          |
          v
canonical UI materialization
  ├─ row/marker semantic data attributes
  ├─ status-panel shell attributes
  ├─ one visible split-layout owner
  └─ row-count / render-unit-count separate units
          |
          v
formal E2E helpers
  └─ read stable ids/attributes and perform current user interaction
```

E2E must never again treat old debug DOM, i18n copy, hidden child elements, or an old localStorage owner as product authority.

## Failure grouping and fix decisions

| Formal spec | Direct failure | Root-cause classification | Fix contract |
| --- | --- | --- | --- |
| `v4-edit` | edited reply never appears | the E2E still writes newText into the main composer; the current product requires inline Edit → inline input → inline Send | helper precisely resolves the user rowId and uses `v4-edit-input/submit-${rowId}`; keep the rewind/rerun strong assertions |
| `v4-fork-edit-branch` | edited reply never appears | same source as `v4-edit` | reuse the same inline edit helper, then prove the fork child has only the new branch |
| `v4-compact` | waiting for `[compact]` | old debug text oracle; V4's actual marker status is `success` | the timeline row exposes marker type/status/origin; the helper asserts structured attributes, not English/Chinese copy |
| `v4-background-work` | the running item never appears | the unified status panel is mini in a narrow pane, and items only mount in the expanded "terminal/agents" sections; after cancellation the running item should disappear | first read the panel shell's typed running count, then expand the corresponding section; after cancel, assert the ACK and the item's disappearance |
| `v4-goal` | the old goal banner never appears | goal migrated to the unified status panel; the old banner/TID has no production reference | the panel shell exposes goal objective/status in both mini and expanded; the helper reads pane-scoped |
| `v4-delete` | delete TID missing | the WIP header slimming mistakenly deleted the UI entry of the frozen protocol and the SessionPane command wiring | restore the touch-accessible delete action; return to draft only after accepted/noop, not after failed |
| `v4-rename` | rename input missing | same WIP slimming mistake as delete | restore the header rename input/submit and the `renameSession` ACK wiring |
| `v4-sidebar` | rename input missing | same source as rename | after restoring the entry, keep verifying the sessions-index custom title and the post-delete list convergence |
| `v4-load-older` | expected 70 raw rows, got unit count 1 | `data-row-count` has drifted from raw projection rows to turn render units; a single turn of 70 blocks also cannot prove pagination | separate window/raw total/render unit/mounted unit; the fixture changes to multiple completed turns; the anchor verifies by turn unit |
| `v4-scroll` | expected 50 raw rows, got unit count 1 | same source as load-older; a single turn cannot form a stable long list | multi-turn history + a controlled-stream new turn; different counting units must never be compared |
| `v4-split-persist` | ratio not restored after refresh | after a draft split promotes to a group, the paneLayout shadow owner remains, and the divider writes the wrong store | consume the source layout on successful promotion; the group persists the ratio itself; remote compact does not enable groups |
| `v4-split` | pane resurrects after close | after group GC, falls back to an uncleaned shadow split | same ownership-transfer root fix as split-persist; after close only a single pane remains |
| `v4-stop-queue` B08 | provider request failed | first send immediately while the draft prewarm ACK is pending; the fallback session creation only reads the not-yet-hydrated `draftConfigRef`, losing provider/model/thought and wrongly falling to builtin/real requests | the fallback uniformly merges sync initial config → user draft config → app followupMode; the pending-prewarm unit test and the B08 strict E2E both gate it |
| `v4-turn-navigator` | `Browser.getWindowForTarget` unknown command | the WDIO/Electron window rect API is incompatible with the current ChromeDriver | reuse the cross-platform viewport helper; do not change the product turn navigator semantics |

## Visible projections and test attributes

- A V4 `timelineMarker` row root must expose `data-row-kind="timelineMarker"`, `data-marker-type`, and `data-status`; compact also exposes `data-origin`.
- The unified status panel shell must keep the same semantic attributes across the `mini` / `panel` visual branches: goal status/objective, running background count. Expanding a child only affects visible detail and does not change the shell's authority.
- The timeline exposes simultaneously: raw `windowRowCount`, raw `totalRowCount`, and logical `renderUnitCount`; mounted units are counted through a separate turn-unit attribute. Raw rows and turn units must never be compared directly.
- The entries and command ACKs of edit/retry/fork/delete/rename must be verified through stable TID/command probes; the main composer draft and the inline edit draft are two independent states.

## Split ownership

```text
draft / ungrouped split
  owner = paneLayout:v2
       |
       | second pane binds a normal session and promotion succeeds
       v
multi-session workbench group
  owner = workbench-groups:v1
  paneLayout:v2 = single primary (consumed source)
       |
       +-- divider ratio -> group.root
       +-- refresh -> group.root
       `-- close to one pane -> group GC -> ordinary single pane
```

`workspaceIdentity?.trim() || workspacePath` continues as the group/session isolation key. This state only lives in the renderer-local desktop/ordinary Web workbench; mobile `/remote`'s `web-remote-replayable` does not create, restore, or persist groups.

## Pagination and cold boundaries

The provider sends multiple text blocks within one turn: live shows multiple raw segments. A cold transcript of old data has only one merged text part; data written after [Assistant content block order](../../apps/spark-cli/docs/design/v2/model/assistant-block-order.md) has one part per text block, with cold and live row counts identical. To stay compatible with old data, the load-older/scroll fixtures still build history from multiple real completed turns, ensuring live and cold share the same turn-unit semantics.

Also keep an independent bug-candidate: if a raw row tail is cut in the middle of a huge single turn, the UI unit key, prepend anchor, and automatic loadOlder on insufficient viewport must have small unit tests; E2E manual fake scrolling must not mask it.

## Acceptance order and pruning

- Accept: the 14 existing formal cases above, fixing either the existing product semantics or the test materialization.
- Not added: Docker admission, mobile replayable E2E, a full status-panel visual cross-product, all window manager API cross-products.
- Not pruned: edit rerun, rename/delete, split close/ratio, loadOlder, scroll, B08, and the turn navigator all stay formal.
- First run each failure group's unit/focused RED→GREEN, then the corresponding strict single-spec, and finally rerun the 29-spec strict batch and the default CI-style batch.
- Per the user's request, this round does not run Docker; the desktop batch only proves `desktop-continuous` and does not claim mobile `web-remote-replayable` coverage.
- Formal CI must first run the conversation admission audit and run in strict case-local fixture mode; the summary must cover all expanded specs file by file, not only check `tests.total > 0`, and must not let a legacy replay fallback fake-green a missing matcher.

## Targeted fix progress

As of 2026-07-11, all 14 first-round failing specs have individually turned green under the strict fixture pool:

- `background-work`、`compact`、`delete`、`edit`、`fork-edit-branch`、`goal`、`rename`、`sidebar`：run `v4-ui-formals-strict-20260711-032153`，8/8。
- `load-older`: run `v4-load-older-strict-20260711`, 1/1; 25 turns, 75 raw rows, cold tail 60, and prepend anchor all pass.
- `scroll`: run `v4-scroll-strict-20260711`, 1/1; 14 turns, controlled stream, no pull-back, and return-to-bottom all pass.
- `stop-queue`: run `v4-stop-queue-strict-after-prewarm-fix-20260711`, 3/3 (including B08).
- `turn-navigator`：run `task6-turnnav-fix-final-20260711`，1/1。
- `split`：run `v4-split-strict-after-owner-fix-20260711`，1/1。
- `split-persist`: run `v4-split-persist-strict-dynamic-owner-20260711`, 1/1; also proving the dynamic single owner of a promoted group vs a sidebar ordinary split.

## Overall gate closure

As of 2026-07-11, both desktop non-Docker full batches have passed:

- strict provider pool: run `task6-strict-green-20260711`, 29 specs, 34/34 tests, 0 failed; only `common.json` + 29 case-local fixtures loaded.
- default CI-style automatic fixture resolution: first run 33/34, the only failure being scroll waiting only for the render unit and reading 41/42 before the last turn's assistant/timeline rows fully materialized; after completing a full 3-row turn barrier, the single-spec run `v4-scroll-ci-barrier-fix-20260711` passed 1/1, and the complete rerun `task6-ci-style-green-rerun-20260711` was 29 specs, 34/34 tests, 0 failed.

The review-added SWG10/SWG11 and the formal CI strictness do not roll back the product contracts above: deleting a group primary must return to draft, and `web-remote-replayable` must bypass group restore/create/persist/consume; CI must have admission audit + strict case-local + expected spec file coverage validation. They are gated by UI targeted tests and CI/config tests respectively, and mobile replayable is not passed off as this round's desktop E2E evidence.
