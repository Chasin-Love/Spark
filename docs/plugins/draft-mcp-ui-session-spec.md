# MCP UI Apps in draft sessions

Status: implementation committed, automated verification passed; the 3 P2 findings from the implementation review are fixed, with targeted regression and an independent re-review passed. The approach finished static review on 2026-10-15; implementation was based on staging `a45957d5e10f5bc1fe008672ae3350e92cf331a6`, verified on 2026-10-17.

2026-10-19 integration verification: merged staging `e43277b8de`, keeping the sidebar full view and the first-send result restore chain. Types, lint, architecture checks, and 328 targeted tests across 14 files passed; the full `PLM-UI-001` regression passed on Electron 44.7.0. Because the merge included config changes, affected selected the full test set, which was skipped per repo rule; the skip was not recorded as a test pass.

Fix background: clicking "Full access" on an approval card from the real PDF plugin in a draft failed. A draft has no persisted session master record yet, but the grant path committed execution/receipt directly, triggering a `session_entry.session_id` foreign-key error; run logs match an isolated reproduction against the real adapter. The relevant grant code was unchanged across this merge. Existing E2E covered only allow-once/deny, and the adapter unit test's simplified tables declared no foreign keys; this change fills in the grant path and its regression. Passing pre-existing automation is not treated as historical verification of full access.

## Draft full-access fix (2026-10-19)

The approval card's "Full access" reuses the CLI runtime's permission owner. An unpersisted draft only applies the in-memory permission and publishes the original grant event; a formal session keeps the original execution/receipt transaction. First send persists the same session under the current config, without registering a task early and without adding a receipt backfill queue or loosening the foreign key.

After the grant's async preparation completes, first wait for an already-started session persistence, then decide the write path; when no persistence is in flight, no async wait is inserted between the check and the draft's in-memory apply. A retry of a failed grant on the same interaction reuses the original event; it must not re-pull from the queue or overwrite a later permission choice.

The draft Composer only observes new grants of the effective plugin session it belongs to, updates the permission field, and keeps body, Plan, and model. Switching the source establishes a new observation starting point; first-send promotion does not replay old grants. A later explicit user choice takes precedence. The permission dropdown still configures the next Submission and is not changed to modify the plugin runtime immediately.

```mermaid
flowchart LR
    A[Approval card full access] --> B[Async preparation and waiting for in-flight persistence]
    B --> C{Persisted}
    C -->|No| D[Draft in-memory grant]
    C -->|Yes| E[Original grant transaction]
    D --> F[Publish the same grant event]
    E --> F
    F --> G[Owning draft Composer syncs]
    G --> H[First send saves current permissions]
```

Real SQLite foreign keys, draft grant/first-send, persistence interleaving, event-publish failure retry, and UI identity isolation all have regressions. PLM-UI-001 covers full access, follow-up calls, and first-send permissions, with screen recording. A real-PDF retest confirmed that approvals accumulated before the grant keep their original lifecycle and later calls use the new permission; tool-usage write alerts are out of scope for this patch.

2026-10-28 integration constraints: synced staging `4e42f061f2`, reusing the unified session lifecycle owner, background retention of resource declarations, and the promoted `plugins/marketplace/plugin-management-ui-market.test.ts`. App business unit tests were retired per repo decision, so historical counts do not represent current coverage; current acceptance uses Electron E2E, browser scenarios, and the retained CLI tests.

This round's verification: root and CLI type/lint, architecture, and E2E fixture checks passed; 138 CLI tests, 8 shared-approval browser tests, and 6 test-evidence retirement checks passed. Electron 44.7.0 run `desktop-e2e-20261028080939958-p772-17d40b5d35bfdf55` passed in full (1/1), with screen recording and keyframes kept. The first run failed at the old tiled project-selection step and passed after switching to the local-project submenu per the run screenshots; after the permission/SQLite fixtures closed unrelated MCP auto-connect, the finish had no unhandled errors. When engineering affected selected the full set, it was skipped per rule and not counted as a pass.

2026-10-19 follow-up integration: synced staging `52cd1bc1d3`'s MCP display-mode handshake constraints and full-access risk confirmation. Page creation keeps both pre-handshake hiding and draft retain; full access requires ticking the risk confirmation first, then follows the original draft grant chain. Verification passed: 106 root targeted unit tests, 77 CLI targeted unit tests, 8 shared-approval browser regressions (390/1200px, dark and light themes), root and CLI type/lint, architecture, and fixture checks. PLM-UI-001 passed on the first run after rebuild, with recording, run `desktop-e2e-20261019141816996-p97481-20715c08f4641950`. Affected selected the full set due to upstream config changes and was skipped per rule, not counted as a pass. The promotion path of other cases is kept.

## v3.17.2 port (2026-10-30)

Based on `hotfix/v3.17.2`'s `c3bb5e783a`, porting the standalone commit `c87528891a` already merged into staging. Only the draft entry, keep-alive, first-send promotion, and full-access fix defined by this spec are ported; the hotfix's first-send settlement idempotency, navigation-generation protection, and existing browser security fixes are kept, and no other staging features are merged. Database, protocol, and plugin lifecycle constraints are unchanged. This branch's verification results are recorded separately; historical runs are not reused as pass evidence.

This round's macOS arm64 / Electron 44.7.0 `PLM-UI-001` passed on the first run (1/1, 0 skipped), run `desktop-e2e-20261030044614273-p5180-8d87823b0b07505c`; recording and keyframes are saved under `packages/desktop/.e2e-artifacts/desktop-e2e-20261030044614273-p5180-8d87823b0b07505c`. Coverage: opening before the first turn from main nav, full access, zero formal tasks, full view and workspace switching, first send with the same session/guest, and both kinds of stale-open cancellation. CLI 138 tests and shared-approval browser 8 tests passed; root and CLI type/lint, architecture, E2E type and fixture checks passed. Engineering affected selected no tests and was not used as a run-pass item. Windows/Linux real machines, a real phone, real-model sampling, long-running background reclamation, and historical-combination regression gaps were not retested.

## Goals and product constraints

In a desktop local workspace, the user can open a plugin MCP UI App, read resources, and call tools without sending a first chat message. A configured and ready model Provider is still required. Ordinary plugin operations create no chat turn and do not register the draft as a formal task early.

| Entry or operation                     | Target behavior                                                                                          |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Draft sidebar start page, plus menu    | Open the plugin in the owning pane's draft session                                                       |
| Session right-side plugin marketplace  | Use the owning pane's effective session; drafts allowed                                                  |
| Main-nav plugin marketplace            | Offers "Open UI": pick a surface first, then enter the target workspace's root draft and open; enters the draft even when a formal session is currently selected |
| Opening from main nav again            | Reuses the existing root draft, project choice, and unsent content; repeated clicks never create another draft |
| Returning after switching conversation or workspace | Reuses the original session/guest within the existing retention window; reclaimed pages rebuild via the existing widgetState mechanism |
| User explicitly sends the first message | Follows the existing first-send flow, promoting the same session to a formal conversation               |
| Plugin explicitly requests sending a message | Follows the existing gesture, edit-confirmation, and sending rules; may constitute the first send   |

Desktop keeps the single main pane plus sidebar full view; right-side entries follow the owning pane. When an open request is issued, the workspace, pane, and draft generation are pinned; async completion must not drift to a new focus. Main-nav entries always point at the workspace root draft. The full view changes layout only: the same SessionPane, plugin guest, and unsent input are unchanged.

Install, enable, config, and permissions keep their existing semantics. A successful install or enable from the recommendation area only refreshes state; the user still clicks "Open". Web, phone, and remote workspaces keep the existing unsupported notice; cross-app-restart restore is not added this time.

## State and ownership

```mermaid
flowchart TD
    A[Sidebar or right-side marketplace] --> B[Capture owning pane and workspace]
    C[Main-nav marketplace] --> D[Pick a surface and enter the root draft]
    B --> E[Existing draft prewarm coordinator]
    D --> E
    E --> F[Real CLI session ready]
    F --> G[Wait for the target MCP's existing connection task]
    G --> H[Page manager creates and retains the plugin guest]
    H --> I[Switch conversation or workspace]
    I -->|Return| H
    H --> J[Explicitly send the first message and be accepted]
    J --> K[Same session promoted to a formal conversation]
    K --> L[Release the original draft slot binding]
    L --> M[The next draft uses a new session]
```

| State                                            | Sole owner                                  | Constraint                                                       |
| ------------------------------------------------ | ------------------------------------------- | ---------------------------------------------------------------- |
| session, MCP, tool permissions, message admission | CLI runtime and the existing CommandInbox  | Opening an App sends no placeholder message and builds no second message queue |
| Draft creation, generation, promotion, release   | Existing DraftSessionPrewarmCoordinator     | Page keep-alive only adds a reference; it never creates a session itself |
| guest, instances, resource subscriptions, page capacity | Existing window page manager         | Unmounting the React display anchor does not destroy the page    |
| Plugin tab ownership and display                 | The pane's effective plugin session projection | Does not change the formal task's activeTaskId semantics      |

In a draft, `activeTaskId` stays `null`. The effective plugin session resolves as "formal session -> session being restored by first-send result -> current draft prewarm binding", following the existing first-send restore flow; no new prewarm session is created during a restore. The projection must not become another piece of session lifecycle state.

Pages follow the existing [MCP page retention and background execution](../plugin-ui-background-execution.md) and [plugin UI contract](../../packages/ui/src/plugin-ui/CONTRACT.md): only resources declaring `backgroundRetention: true` apply for background retention; undeclared pages are reclaimed by the hidden-five-minutes and capacity rules. When a window holds more than four declaring pages, pages inactive and not busy for thirty minutes may be reclaimed. Draft retain only keeps the session; it does not exempt a guest from the existing reclaim rules; a reclaimed page rebuilds via the existing widgetState mechanism, and arbitrary unsaved memory cannot be promised indefinite retention. Explicit reload, task deletion, window close, and source/runtime invalidation follow the existing release paths; task and page admission remain 30/64.

## Implementation changes

### 1. Unified open request and plugin ownership

- Reuse workspace's request-delivery pattern to carry one open request at the app layer. After the main-nav marketplace unmounts, the target pane takes over the request; a marketplace hook about to unmount must not hold the subsequent creation flow.
- Multiple surfaces are chosen before the jump. Entering the root draft keeps the original `draftProjectId` and input, avoiding an accidental invalidation-version bump from calling the create flow.
- Give the sidebar visibility scope a separate `pluginUiSessionId`, used only by plugin tabs, launch entries, and the right-side marketplace. Ordinary browser, terminal, and other tabs keep using the original `ownerTaskId`.
- A request is consumed only once. The original target identity is held while opening; after the source is revoked, the binding changes generation, or the target is dropped, a late result must not open into a new target. When navigating to a formal session, promoting on first send, or re-entering a draft, the old request is canceled in the same state update in the workspace store. When switching workspaces or entering another window tab, the app layer synchronously revokes pending requests leaving the workspace at tab activation; already-open pages stay retained.
- An empty draft keeps the original sidebar default state; explicitly opening a plugin shows the matching tab, and returning can restore the retained plugin page. While a page is still retained, hiding the anchor must synchronously unbind it per existing rules and must not cover other sessions.

### 2. Draft keep-alive and first-send promotion

- Reuse the existing `acquire`, `waitForSession`, generation subscription, and `invalidationVersion` checks, adding only a keep-alive reference held by the page. The keep-alive reference neither fakes a display subscription nor participates in subscription-version computation.
- While a page holds a reference, pane unmount only releases the display subscription and does not delete the draft session. The reference is released when the page is truly destroyed or the binding invalidates; during an explicit reload the reference is held continuously, avoiding an in-gap mistaken delete.
- After the first send is accepted, the promotion must atomically mark the session formalized and release the coordinator's current draft binding and root slot mapping. It must not wait for the display subscription to unmount or the page references to reach zero.
- Promotion keeps the original session ID, guest, instances, and plugin context. The next draft acquisition must create a new session and must not return the promoted session again.
- With neither a display subscription nor a page reference, the original prewarm reclaim rules apply. A prewarm config change with no consumer may defer reconcile until return; a real source/runtime invalidation is still handled immediately by the existing events.

### 3. Draft interaction wiring

- Approval/question dialogs, PluginUiSessionProvider, attachment upload, and the Composer plugin context switch to the effective plugin session. Plugin availability separately checks that session's lease, snapshot identity, and runtime readiness; the rule that the chat timeline hides history messages in draft state is unchanged.
- The plugin context is isolated per effective session, kept when returning to a draft, and carried into the first send; a new draft must not inherit old context or attachments. A single page or MCP connection failing does not clear pending context; only sending, task deletion, or draft binding invalidation cleans up the corresponding session.
- Action scopes keep being queried dynamically. When a pane is inactive, actions depending on the Composer use the original unavailable feedback; background plugin messages must not be sent into another current session.
- Ordinary resource reads and tool calls produce no chat turns. `ui/message`, sampling, and follow-ups follow the existing capability, permission, gesture, and confirmation rules; plugin permissions are not widened.

### 4. Reuse the existing MCP waiting and page mechanisms

The latest baseline already has `waitForAppConnection`, pool forwarding, and the session/connection generation check after `uiOpenInstance` waits. This change reuses those capabilities directly, keeps their regression tests, and adds no new MCP port or manager of the same kind.

Waiting only targets the target server's existing connection task; it does not trigger reconnects and does not wait for other servers. Synchronous checks on existing instances still reject stale identities immediately. `mcpUiOpenInstance` is already in the concurrent request channel and needs no transport-queue change. Resource and surface validation follow the existing bridge and protocol boundaries.

Duplicate-open merging, page admission, prepare single-flighting, late-token closing after destroy, and same-page reload all reuse existing implementations. No new sleep, polling, or auto-retry counts may be added to mask identity-synchronization problems.

### 5. Completing delete and invalidation cleanup

V4 `deleteSession` uniformly calls `closeSessionRuntime`. The lifecycle owner first publishes the deletion and detaches running instances, blocking new commands from entering a half-closed runtime; then cancels MCP UI calls, cleans up instances and the App tool, waits for session-prefix unsubscription, and closes the App. Release errors are aggregated and isolated by the same owner; the bridge does not build a second cleanup path.

Do not rely solely on the indirect invalidation when the last MCP connection lease closes: while the same connection is still held by other sessions, the deleted draft's tokens, calls, and resource subscriptions must still be revoked. A late return must not restore an old instance, and a tool call with an unknown result must not be auto-replayed.

## Acceptance and delivery order

| Scenario                                                        | Must prove                                                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Cold draft opened from sidebar, right-side marketplace, main-nav marketplace | A real plugin reads resources and calls tools successfully; zero chat turns, zero formal tasks |
| Draft tool needs approval                                       | Both allow and deny return correctly; the approval binds to the original draft             |
| Switch conversation/workspace after editing, close the visible tab and return | session ID, guest identity, and unsaved content unchanged                        |
| Main-nav marketplace unmounts, repeated clicks, multiple surfaces | The request is consumed once by the target pane; original input and project choice kept |
| Multiple panes, focus or workspace changed mid-open             | The result applies only to the original target; no crossed pages, no focus stealing        |
| First send with context and attachments                         | The same session is accepted once, pages do not reload; the next draft gets a new session  |
| Slow MCP, unrelated MCP stuck, connection failure               | Only the target connection is awaited; success needs no manual refresh; failure keeps the original error and reload entry |
| Draft deletion, runtime/source generation change, reload, late responses | Old instances and calls invalidated; other sessions on the shared connection stay usable |
| Insufficient capacity                                           | Existing page reclaim and admission budget apply; the draft side never force-evicts active or busy pages |
| Compatibility                                                   | Chinese and English, dark and light themes, and desktop platforms behave identically; Web/phone/remote create no local sandbox |

Sync the spec and failing tests first, then implement. Keep the existing tests for draft prewarm, marketplace unmount/switching, and recommendation entries; add unit tests for coordinator keep-alive/promotion and shared-connection delete cleanup, plus desktop E2E covering entries and a real guest. Run the root required checks, affected unit tests, and corresponding CLI checks; E2E is maintained per the repo case/spec workflow. Commit locally after passing the required verification; do not auto-push or create an MR.

During implementation, update the outdated rules "main nav offers no Open UI" and "drafts have no entry" in the [marketplace interactions spec](./plugin-market-interactions-scope.md), and sync the plugin UI/CLI contracts and E2E. This document is the unified spec for the feature; when implementation ends, update this document's status and verification evidence instead of creating a duplicate summary.

## Review and verification boundary

- The 2026-10-15 static approach review converged over two rounds, ending Ready. It filled in post-promotion draft unbinding, instance cleanup on delete, and independent plugin ownership.
- The 2026-10-16 document check confirmed target-MCP waiting was already provided by the baseline, so the implementation scope changed to reuse; draft subscriptions already had generation protection, which is also kept.
- The 39 pre-existing related unit tests passing was evidence of the previous baseline's old behavior, not this approach's acceptance result. At the approach stage the feature was not yet implemented and no new-behavior E2E had run; implementation evidence follows below. The unverified boundaries of the full desktop main sandbox and real-model sampling remain.

## Implementation and verification record

- The draft coordinator gained page keep-alive references; promotion releases the draft slot immediately while pages keep holding the original session. Pane registration only projects the effective binding, and plugin entries do not change `activeTaskId`'s product meaning.
- Main-nav requests are stored in the existing workspace store and consumed once the root pane is ready. The Composer plugin context is kept in-window per effective session and cleared after the first send; permissions and attachments reuse the original command entries.
- V4 deletion first cancels UI tool calls, revokes instances and the App tool, then closes the App; other sessions on the shared MCP connection stay usable.
- Root typecheck, lint, and architecture checks passed. Affected unit tests: 324 files, 4118 tests; CLI cold-resume and MCP-readiness regression: 62 tests passed, CLI typecheck and lint passed. E2E type check and fixture static checks passed.
- macOS Electron `PLM-UI-001` passed, run `desktop-e2e-20261016160029489-p71731-393c1051e3804bad`: opening from main nav and sidebar marketplace before the first turn, real MCP tool allow/deny, zero chat rows, context and input retention, closing and reopening the tab, returning across workspaces, first send reusing the same guest, and the original project enable/disable/inherit/uninstall regression. The case stays pending, not yet manually promoted.
- Windows/Linux real machines, cross-restart state restore, and real-model sampling were not exercised this round; cross-restart restore is out of scope this time.

## Implementation review (2026-10-17)

Fable completed an independent read-only review of `254113a332`; the core path matches the approach, with no P1 and 3 P2 findings. The 3 findings below were confirmed and fixed; targeted regression passed, and an independent re-review confirmed all closed.

| Priority | Finding                                                                                                                        | Fix scope                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| P2       | V4 deletion did not wait for session-level resource unsubscription; per-instance async unsubscription could race shared pool lease release. | Reuse the old close path, waiting for resource unsubscription before App close; added multi-server ordering and shared-connection isolation regressions. |
| P2       | When a single MCP server invalidated, the page callback cleared all pending plugin context for the session.                     | Keep still-valid pending context; clean up only at the matching boundaries: send, session delete, or draft binding invalidation. |
| P2       | Main-nav requests only checked the config invalidation version; after leaving a draft or first-send promotion, an old request could survive into the next draft of the same project. | Bind request cancellation to the original draft's navigation and promotion boundaries, covering slow-prewarm, leave, and first-send races. |

Targeted regressions failed on the old code first, then passed after the fix: a V4 integration test confirms App-close waiting with a two-stage unsubscription Promise; a page test confirms a single source/runtime invalidation keeps two plugins' pending content; store tests cover navigation, promotion, draft re-entry, and config invalidation. Real Electron used a controlled RPC to pause prewarm, verifying that navigating to a formal session or another workspace after a main-nav open cancels the request, and returning to the same project's draft no longer opens the old plugin. Four additional P3 suggestions: catch the construction exception of an invalid retain, feedback for opening in a read-only workspace, the product choice of main-nav split reset, and context reclamation for formal sessions without pages. Split behavior stays a product decision and was not changed on the review's say-so.

### P2 fix verification

- Root typecheck, lint, architecture checks passed; affected unit tests against baseline `85b4830c84`: 179 files, 2307 tests. CLI typecheck, lint, and cold-resume/MCP-readiness 62 tests passed; the two-page context targeted regression (3 tests) passed.
- macOS Electron `PLM-UI-001` run `desktop-e2e-20261017020217277-p10138-e212efe6fd1c84c2` passed, including the two old-request cancellation branches (switch to history session, switch to another workspace) plus the full original-feature regression. E2E type and fixture checks passed; the case stays pending.
- The first run stalled on the test wrongly waiting for the old `draftRuntime` field; it passed on rerun after switching to the effective-plugin-session-driven start-page recommendation area, with no product-code change for this.
- The remote freshness check was blocked by a local Git credential read failure; the fix is confined to the reviewed baseline, with no branch update or merge. Windows/Linux real machines and real-model sampling were not retested.

- The cross-workspace cancel regression first reproduced in run `desktop-e2e-20261017020044103-p3035-611908664f249406`: the old request was still non-empty. After the app layer subscribed to the existing tab store's navigation commits, both navigation branches passed in the final run; subscription cleanup only unsubscribes and never cancels requests by unmount timing or timeouts.

### P2 re-review conclusion

On 2026-10-17, Fable completed an independent read-only re-review of `85b4830c84..b63354119e`, confirming all 3 P2 findings closed, with no new P2 or deterministic bug found. Delete waiting, context retention, and navigation/promotion/cross-workspace cancellation all match this spec; no timeouts, generation counters, or execution queues were added.

The following non-blocking boundaries are kept, without widening this fix round:

- A single-page draft reclaimed after the page invalidates and releases its keep-alive reference may leave pending context for that dead session ID. The content only resides in memory, is invisible, and belongs to the existing P3 context-reclamation item.
- V4 deletion releases the App event subscription only after waiting for resource unsubscription, and during the wait events can still be delivered to the gateway; the old close path unsubscribed events earlier. No functional impact found so far; recorded as a static ordering risk.
- The CLI regression proves the wait order through a real gateway and facade spy but did not exercise multi-server unsubscription against a real pool/adapter; the page regression did not cover the single-page orphan path above. The Electron case remains pending and is not a CI gate. The unverified boundaries of Windows/Linux real machines and real-model sampling are unchanged.

### Full-access fix verification

- The failing test first reproduced the real SQLite foreign-key error and the premature commit during in-flight persistence; after the fix, 35 CLI targeted tests passed (including desktop continuous and phone replayable grant-projection restore), and root affected tests passed: 29 files, 376 tests.
- Root and CLI type checks, lint, and architecture gates passed; existing alerts kept. The grant entry is registered in the existing cli-session-execution module, with permissions still owned by the Core runtime.
- Electron 44.7.0 PLM-UI-001 run `desktop-e2e-20261019103901369-p31239-d00a1707b0be388d` passed with recording: after full access, tool returns, Composer syncs, session/entry row counts are zero; later calls need no approval, cross-workspace return and first send keep permissions, and the same session/guest is promoted. The case stays pending.
- The first E2E launch exited on a wrong fixture path; the second completed the interaction assertions, but recording failed because the local encoder dynamic library was missing. A rerun with the existing standalone encoder passed. Real-PDF retest: after picking the sample document, choosing full access on the check_document approval succeeded; subsequent continuous polling passed under yolo with no grant gateway errors, and session, session_entry, and message row counts stayed zero. Approvals accumulated before the grant are still handled one by one or canceled by the existing timeout, never batch-allowed.

- Independent re-review completed with no blockers; the reviewer additionally ran 15 CLI tests and 1 UI draft-grant test, all passing. Non-blocking boundaries: the draft projection rebuild failure path and the persistence-Promise rejection path are not yet directly injected in tests; the E2E approval double-click carries a statically inferred stale risk; cross-package module registration keeps the original Core implementation ownership. Windows/Linux real machines and a real phone were not tested; the phone only verified the replayable projection.
