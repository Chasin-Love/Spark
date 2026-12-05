# Browser Tab In-Process Default Persistent Lifecycle Spec

> Status: product lifecycle semantics confirmed; the 32-logical-tab hard cap and cross-restart restore are covered by
> `2026-07-31-browser-tab-residency-budget-spec.md`, which supersedes this doc's original "always live / no cross-restart / explicit close only" boundary.
>
> Background trace: in `model-io-sess_3b29b7bb-c7b3-406f-8460-5462b4ce3d3a.jsonl`, in the first turn the Turing Community page was
> implicitly kept as a handoff, while in the second turn the Baidu page was automatically closed at `turnEnded` because a handoff already existed. This difference is not a model or
> user close; it is a data-loss lifecycle defect caused by the old "keep only one tab as fallback" policy.

## Feature/change summary

| Field | Decision |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| Change         | IAB tab changes from "turn-temporary resource, explicitly kept" to "Spark in-process persistent resource, explicitly closed" |
| User-visible entry | browser-use tabs created by agent `browser.tabs.new()`; tabs the user opened and the agent claimed |
| State owner | `BrowserGuestManager` in Electron main manages control; the residency coordinator manages the logical cap; the renderer keeps the tab shell |
| Close authority | model explicit `tab.close()`; user manual close; LRU auto close beyond 32 logical tabs per window; workspace cleared; recovery orphan fallback |
| Out of scope   | adaptive renderer budget; persistence for extension/CDP backends not yet implemented |

## Clarification log

| Round | Question | User confirmation | Fixed boundary |
| -------------------------------- | ---------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 1 | Should keeping tabs depend on the model writing lifecycle JS | It should not; keep all by default | `turnEnded` must not auto-close tabs |
| 2 | May a tab not listed in `finalize({ keep })` be closed | No; without an active close it must be kept | `keep` omission has no delete semantics |
| 3 | Does "save by default" span a Spark restart | Only during the running of the current Spark process | `closeWindow`/process exit may reclaim; no new persistent restore |
| 4 (2026-07-31, revised 2026-08-05) | Introduce cross-process Tab restore and a logical tab cap | Introduce, and revise per run feedback | Tab shells restore across processes; at most 32 logical tabs per window, over the limit the oldest safe candidate is fully closed; snapshot 100 pages/64 MiB/500 history |

Round 4 is a new product decision that supersedes round 3's "no new persistent restore"; see the residency spec for the detailed state machine.

## Boundary decisions

| Boundary | Decision | Forbidden behavior |
| ------------------------- | ------------------------------------------------------------- | ------------------------------------------------ |
| `tabs.new()`              | After successful creation, stays visible and controllable by default | Must not close because the turn completed, an exception occurred, or the model forgot finalize |
| `turnEnded`               | Only cancels pending requests of that turn; keeps all tabs | Must not pick a "final active page" and close other tabs |
| `tabs.finalize({ keep })` | Applies the `handoff`/`deliverable` marks only to tabs in `keep` | Must not interpret not-listed-in-`keep` as close |
| `markHandoff()`           | Explicitly marks continued control across turns; does not affect other tabs | Must not turn other active tabs into temporary pages |
| `markDeliverable()`       | At turn end releases the tab to the original conversation but keeps it visible | Must not close this tab, other tabs, or publish to other conversations |
| `closeSession`            | Cancels pending requests, releases tabs to the original conversation, keeps the webview visible | Must not close tabs, nor make them claimable across conversations |
| `tab.close()`             | Model explicitly closes one tab | Must not spread to other tabs in the same scope |
| User closes a tab | Treated as a user-initiated close and deletes the matching snapshot | Must not re-create a closed tab automatically |
| Window/process exit | Reclaims only the live guest; keeps logical tabs that meet persistence conditions | Must not be interpreted as the user closing tabs one by one |
| The 33rd logical tab | Fully closes the oldest safe candidate by LRU, and deletes the restore facts and the renderer tab shell | Must not destroy only the guest and keep a suspended tab shell |
| forced restore orphan | When shell/page-state/restoreUrl are all missing, targeted close of an orphan shell that cannot be restored | Must not be used for ordinary snapshot eviction; must not form a restore/close loop |
| Spark exit | Reclaims live guests; restores logical tab shells from the page-state repository | Must not mount all historical guests at once |

## Domain scope and high-risk cross-products

The main areas are browser tool lifecycle, desktop main guest ownership and renderer side-pane visibility. High-risk combinations:

- Multi-tab × multi-turn: when a handoff already exists, the new active tab must still be kept.
- finalize keep subset × unlisted tabs: unlisted tabs keep their original state.
- session close × agent-created/claimed user tab: both kinds are released rather than closed, and stay bound to the original session ownership.
- desktop-continuous × web-remote-replayable: IAB state is still held by the shared desktop host, and the delivery mode must not change the close semantics.
- window/process lifecycle × session lifecycle: window close/process exit may reclaim, and this rule must not be applied early to turn/session.
- logical tab × live guest: when the cap is not triggered, the stable tab identity is kept by default; lazy restore across restarts allows the guest renderer and
  `webContentsId` to change; closing over the limit deletes the logical tab as well.

## Concept map and state owners

| Concept | owner | Evidence |
| ------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------- |
| tab guest、CDP attachment、lifecycle、scope | `BrowserGuestManager`                        | `packages/desktop/src/main/browserView/browserGuestManager.ts`                                |
| logical tab cap, protection lease, restore state | `BrowserTabResidencyCoordinator` | `packages/desktop/src/main/browserView/browserTabResidencyCoordinator.ts` |
| tab visible webview and user close action | renderer side pane | `packages/ui/src/hooks/useAppPanels.ts`, `packages/ui/src/browser-use/UnifiedBrowserView.tsx` |
| turn/session lifecycle notification | Spark agent runtime → browser control broker | `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`, `agent-runtime.ts` |
| model API and guidance | browser-use plugin API/docs/skill | `apps/spark-cli/packages/browser-use-plugin` |
| process exit | Electron main/window lifecycle | `packages/desktop/src/main/index.ts` |

## Dimensions and candidate decisions

| Case | Initial state | Event | Expected effect | Classification |
| ------- | ---------------------------- | ---------------------- | -------------------------------------------------------- | ----------------------------------------- |
| BTL-001 | two unmarked agent tabs | `turnEnded` | both tabs stay controlled/visible | accepted; old implementation was bug-candidate |
| BTL-002 | one handoff + one active | `turnEnded` | both tabs kept, lifecycle not implicitly rewritten | accepted; main trace regression case |
| BTL-003 | multiple tabs | `finalize({keep:[A]})` | A applies the declared state, B keeps its original state | accepted; old implementation was bug-candidate |
| BTL-004 | agent tab + claimed user tab | `closeSession` | both released as user tabs of the original session, no renderer close triggered | accepted; global unclaimed was bug-candidate |
| BTL-005 | any open tab | model `tab.close()` | only the target tab closed and a tombstone left | accepted |
| BTL-006 | any open tab | user closes tab | webview destroyed, tab no longer controllable and not auto-rebuilt | accepted |
| BTL-007 | any open tabs | window close/Spark exit | live guests reclaimed; restorable logical tabs kept | accepted; new decision of 2026-07-31 |
| BTL-008 | tabs existed in last process | new process starts | tab shells restored; current/visited tab guests lazily restored | accepted; new decision of 2026-07-31 supersedes the old exclusion |
| BTL-009 | create the 33rd logical tab | residency cap evaluation | oldest safe candidate fully closed by protection set and LRU | accepted; see residency spec |

## Accepted assertions and evidence

| Case        | Setup / action                 | Assertions                                                                                        | Evidence                                    |
| ----------- | ------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| BTL-001/002 | send `turnEnded` after creating multiple tabs | close callback is 0; `tabs.list()` returns all tabs | manager unit test + response meta |
| BTL-003     | finalize lists only some tabs | unlisted tabs still in `tabs.list()`; deliverable enters only the owner session's `user.openTabs()` | manager unit test |
| BTL-004     | send `closeSession` after both kinds of tabs | close callback is 0; owner controlled list is empty and user list has all; other sessions' user list is empty | manager unit test |
| BTL-005     | explicit `close` | only the target tab receives the close callback; late attach is rejected | existing manager unit test |
| BTL-007     | close window/manager dispose | live guests cleaned up; explicitly closed tabs not restored | lifecycle unit |
| BTL-008     | restart | stable tabId/shell kept; guest replaceable; snapshot/URL restored per the new spec | repository + manager + Electron restart E2E |
| BTL-009     | open the 33rd logical tab | oldest safe candidate disappears from the DOM, main registry, guest and restore repository at the same time; not revived after restart | manager + Electron 33-Tab E2E |

## Coverage and E2E handoff

- Update BCP-044/046/047/049/052 of `docs/testing/browser-use-coverage-matrix.md`.
- turn/session lifecycle is still covered by `BrowserGuestManager` unit tests; residency adds pure policy, repository,
  manager/UI unit and a real Electron 33+ tab E2E.
- The real UI E2E keeps reproducing "Turing Community → turn complete → Baidu → turn complete"; when the cap is not triggered both original guests exist;
  the E2E for the 33rd logical tab asserts that the oldest tab shell, guest and restore facts are all fully closed.
- desktop continuous and phone replayable share the desktop IAB manager; this change adds no task/session state to relay/main.

## `finalize({ keep })` Semantics Note

`tabs.finalize({ keep })` has no semantics of cleaning up unlisted temporary tabs. This spec keeps only the "no auto-close in process"
product semantics; released tabs must still be isolated by conversation, see
`docs/browser-use/2026-07-14-browser-tab-conversation-isolation-spec.md`. The API shape is unchanged:
omission in Spark IAB has no delete semantics. All model prompts, API semantics, implementation and tests must
state this together, and wording such as "unlisted means cleaned up" must not be used to induce the model to decide whether a page lives.
