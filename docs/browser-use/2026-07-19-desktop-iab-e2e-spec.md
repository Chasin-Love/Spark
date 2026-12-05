# Desktop IAB Browser Use E2E Spec

> Date: 2026-07-19
> Status: product boundaries confirmed, first automation batch has entered `manual-review/pending`.
> Related: `docs/testing/browser-use-coverage-matrix.md`,
> `docs/conversation-session-case-catalog.md`、
> `docs/testing/conversation-session-e2e-coverage-matrix.md`。

## Feature Summary

| Field | Value |
| --- | --- |
| Change | Add repeatable Electron WDIO E2E for Desktop local IAB Browser Use, no longer treating unit tests or one-off manual smoke as formal E2E |
| User-visible surfaces | conversation, Browser/browser-use side pane, real `<webview>` guest, Node REPL images and turn-end screenshots, free-size viewport |
| Existing owners | CLI runtime/browser-client、host/main BrowserControl、`BrowserGuestManager`、renderer side pane、conversation projection |
| First batch | local Desktop `desktop-continuous` + IAB; provider uses case-local deterministic replay; visual assertions are mainly geometric/CDP metrics |
| Deferred | SSH/WSL/Docker, formal restoration of mobile replayable, Windows UAC/App-Bound real machines, extension positive path, unclosed-loop Browser safety confirmation |

## Clarification Log

| Round | Question | User answer | Boundary fixed |
| --- | --- | --- | --- |
| 1 | Whether the first batch is limited to local Desktop IAB | Continue as suggested | Desktop IAB is this round's formal goal; remote and phone only register gaps |
| 1 | Whether synthetic provider replay may drive the real `mcp__node_repl__js` | Continue as suggested | replay only fixes model selection; Browser commands still go through real host/main/webview/CDP |
| 1 | Whether visual evidence uses pixel diff or geometric/CDP metrics | Continue as suggested | Mainly geometry, guest metrics, PNG dimensions; a few screenshots as review evidence |
| 1 | Whether Windows native import is a hard gate this round | Continue as suggested | Protocol/unit kept; signed Chrome, UAC and service cleanup go into a Windows-specific later gate |
| 1 | Whether the unimplemented safety-confirmation/deny anti-bypass becomes formal assertions | Continue as suggested | Keep undefined/deferred; do not guess product semantics from the current implementation |
| 2 | Whether to add "multiple sessions conversing and operating multiple tabs at the same time" | User explicitly requested it | Take two running sessions A/B in the same workspace, each with two IAB tabs, and verify permission, provider continuation, tab/guest/page state and side pane isolation |
| 2 | Whether to add the subagent Browser Use boundary | User explicitly requested it; changed to subagent-allowed on 2026-10-09 | A foreground built-in child may use ordinary Node REPL and Browser, shares Tabs with the conversation, new Tabs are visible in the panel and kept after it ends; after returning to the main Agent the original binding stays usable |
| 2 | How to pick a representative concurrent permission order | Prune by high-risk state combinations | Approve foreground B first, then switch back and approve A; do not permute 3+ sessions/tabs, deny/allowAlways and all subagent methods |

## Domain Scope And State Owners

```text
case-local provider replay
  -> V4 conversation send
  -> mcp__node_repl__js
  -> browser-client / BrowserControlPort
  -> host process
  -> Electron main BrowserGuestManager
  -> renderer <webview> ready/attach
  -> guest CDP / trusted input / screenshot
  -> tool result + response meta
  -> conversation projection
  -> turn-end screenshot before normal completion
  -> TurnComplete
```

| State / fact | Authority | E2E evidence |
| --- | --- | --- |
| Browser API and REPL binding | CLI runtime + browser-client | provider request, tool result, structured error |
| tab scope, selected, pending command, generation | `BrowserGuestManager` | main-side guest registry, command result, real guest URL |
| tab visibility and background mounting | renderer side-pane registry | DOM test id, webContentsId, page JS state before/after switching |
| viewport, DPR, screenshot backpressure | guest CDP + main manager | `innerWidth/innerHeight/devicePixelRatio`, PNG dimensions, capture count |
| conversation image facts | CLI event log/projection | live UI, cold hydration, row source/order/count |

## Dimensions And Equivalence Classes

| Dimension | Included values | Pruned/deferred values | Reason |
| --- | --- | --- | --- |
| Backend | IAB; existing CLI managed CDP smoke as an independent representative | extension positive actions | extension not implemented yet; a stub cannot prove usability |
| Client | Desktop local `desktop-continuous` | formal restoration of mobile `web-remote-replayable` | The phone creates no Browser runtime/pane; later restoration is verified only through shared-host |
| Session | two sessions in the same workspace running at once, two tabs each; background session; single session two turns | 3+ sessions/tabs and the full lifecycle Cartesian product | 2 × 2 already crosses the conversation, interaction, broker, renderer and guest ownership boundaries |
| Tab | agent-created, dual tabs, background keep-alive, cross-turn stable id | human claimed, blank, closed/stale re-entry, app restart recovery | The product only promises in-process tab persistence; human/blank/stale go into independent lifecycle cases |
| API | `tabs.new/list/get/finalize`, `tab.close/goto`, `domSnapshot`, locator `count/fill/click`, CUA `type`, `screenshot` | `press`, dialog, other method × OS | Representatives picked by input, pointer, visual and lifecycle equivalence classes |
| Viewport | normal/free, Fit/50%, zoom `0/+2/-2`, boundary/out-of-range | UA/touch/network/device emulation | Only CSS viewport is defined today |
| Completion | normal, conversation image cold restore | stop/failure, over budget, two consecutive turns, each failure code | The first batch holds the normal-completion dual-image facts first; negative terminal states stay in the BTA gap |
| Security | replay dynamic URLs only accept loopback and fail closed; subagent Browser Use shares Tabs with the conversation | product rejection of URL schemes, payment/delete/upload/secret confirmation and cross-API deny | subagent tab ownership (parent session) is confirmed; the Browser safety product implementation is not closed yet |

## Candidate Decisions

| ID | Setup / action | Expected assertions | Status |
| --- | --- | --- | --- |
| BU-E2E-001 | A has a loaded Browser/browser-use tab, switch to tab-less B, then back to A | B collapses; A's guest stays mounted; webContentsId, URL, history/JS state unchanged; switching back expands it proactively | accepted |
| BU-E2E-002 | replay makes the model run `tabs.new -> goto local fixture -> domSnapshot -> locator fill/click/press -> screenshot` | the real IAB pane activates; trusted input changes the guest; tool/meta correct; the screenshot is a non-empty PNG | accepted |
| BU-E2E-003 | two tabs in the same session across two turns, run `turnEnded` and `finalize({keep:[A]})`, then `list -> get(B)` | both A/B kept; unlisted tabs not closed; get(B) activates both manager and UI; explicit close only closes the target | accepted |
| BU-E2E-004 | A/B in the same workspace, A owns the human tab; mix blank human tabs with agent-created blanks | B's `user.openTabs=[]` and cannot claim; A can still recover; human blanks are filtered, agent blanks stay in `tabs.list` | accepted |
| BU-E2E-005 | after a page input is focused, force the host Composer to grab focus, then call locator fill and CUA/DOM CUA type | text only enters the guest, Composer stays empty; focus token drift fails closed | accepted |
| BU-E2E-006 | run fill/click on animation/hidden duplicate/overlay/iframe/navigation race pages | fill does not wait for click stable/hit-target; unique-visible succeeds; true ambiguity returns candidates; failures do not leak AbortError, TypeError or `undefined.count` | accepted |
| BU-E2E-007 | Agent new/show/activate/set/reset viewport triggering multi-frame layout, then user resize after it stabilizes | 0 warnings during the model layout stable period; after stabilization a user resize only prompts once and dims, without blocking the page | accepted |
| BU-E2E-008 | free sizes `393x852`, `393x1200`, `3840x2160`, out-of-range drafts, exit/re-enter | strict range; failures not partially applied; same guest; tab-local size kept; re-entry zoom returns to Fit | accepted |
| BU-E2E-009 | the same tab at Desktop zoom `0/+2/-2`, using Fit/50% respectively | frame and native guest coincide on all four edges; viewport/DPR=1 unchanged; no clipping/extra scroll extent; center pointer maps correctly | accepted |
| BU-E2E-010 | qualifying Browser API normal completion, explicit `emitImage`, discovery/failure/stop, two consecutive turns and cold restore | appended at normal turn end; an explicit image does not suppress the tail image; negatives not appended; over-budget compressed; after restore only once and order stable | accepted |
| BU-E2E-011 | human top/iframe alert/confirm; Agent `getDialog/handleDialog` | a human sees only one trusted `<host> says` system box; automation keeps going through the Chromium/CDP dialog | accepted |
| BU-E2E-012 | the main Agent caches the Browser object, a subagent lists conversation Tabs and opens a new Tab to operate, then returns to the main Agent | subagent Browser calls succeed and can see the main Agent's Tabs, new Tabs are visible in the current conversation panel; ordinary Node REPL works; the child's Tabs persist after it ends; the main Agent's binding stays usable | accepted |
| BU-E2E-013 | window B reports window A's guest webContentsId | must fail closed; B cannot operate A's guest | bug-candidate; the current implementation appears to lack the `hostWebContents` check, so it is not added to the passing gate |
| BU-E2E-014 | SSH/mobile/Windows signed Chrome/UAC | regress through each side's real path | deferred; needs dedicated environments |
| BU-E2E-015 | after payment/delete/upload/secret confirmation, bypass via evaluate/CUA/backend | the same intent is still rejected | undefined; awaiting Browser safety product implementation confirmation |
| BU-E2E-016 | A/B running at the same time, each raising a Browser permission request and creating two IAB tabs; switch sessions back and forth during operation | each permission routes only to its source session; A/B's `tabs.list`, tab ids, URLs, page state and side pane visibility never cross; background completion does not grab the foreground | accepted |

The representative concurrent states and permission order are fixed as:

```text
A running -> Browser permission A pending -----------+-> approve A -> A1/A2 -> A completes
                 switch session                      |
B running -> Browser permission B pending -> approve B -> B1/B2 -> B completes
                 ^                    |              |
                 +---- foreground ----+---- switch --+

Expected: permission/task, provider continuation, tab registry, guest/page state, side pane
      are all isolated by session; background ready/show/completion does not change the foreground session.
```

The viewport semantics of background execution are fixed as:

```text
renderer inactive / display:none
  -> only means the user cannot currently see that pane
  -> main must still provide a stable, non-zero execution viewport for Browser commands
  -> tabs.new/list/get and later DOM / Playwright commands can complete in the background
  -> the host natural viewport is restored when the session is foreground-visible again

Forbidden: returning the hidden guest's 0×0 host layout as the BrowserTabSummary viewport or throwing directly;
Forbidden: activating a background session, grabbing the foreground side pane, or reusing tabs across sessions just to fix the viewport.
```

The subagent boundary is fixed as:

```text
main: bootstrap -> cache Browser/Tab -> parent-before
  -> child: ordinary Node REPL succeeds
  -> child: documentation/capabilities/tabs/cached Tab/re-bootstrap all denied
  -> main: same Browser/Tab -> parent-after
```

## Pruning Decisions

| Decision | Guard / invariant | Representative coverage |
| --- | --- | --- |
| Do not treat Playwright as a backend | Playwright is a tab API family | IAB full chain + CLI managed CDP smoke |
| Do not start another runtime for the phone | `/remote` must be a shared-host attachment | Later mobile replayable only restores conversation facts |
| Do not test tab recovery across app restarts | IAB only promises persistence within the current Spark process | BU-E2E-003 |
| Do not run all method × OS × zoom combinations | high-risk equivalence classes and pairwise are enough to distinguish behavior | BU-E2E-005/006/008/009 |
| Do not claim extension usable with a stub | unavailable members/backends must be hidden | discovery contract/unit; positive path deferred |
| Do not freeze unconfirmed safety behavior | the current matrix is still to-be-implemented | BU-E2E-015 stays undefined |
| Do not permute 3+ sessions, 3+ tabs and all permission response orders | 2 × 2 already crosses the conversation, interaction, broker, renderer and guest ownership boundaries at once | BU-E2E-016 |
| Do not fully permute subagent × all Browser methods | init, tabs.new/list, goto, fill and reads cover the init, transport and tab-ownership equivalence classes | BU-E2E-012 |

## E2E Handoff

- The first-batch representatives of `BU-E2E-001/002/003/005/006/007/008/009/010` enter conversation `manual-review/pending` with case-local replay; each case is still marked partial per the matrix and does not mean the full candidate is covered.
- Pure Browser UI/guest lifecycle cases go into the Browser Use dedicated manual-review spec; the local HTTP fixture is started by the test process, URLs are injected through replay markers, and public-network dependency is forbidden.
- This round first implements the real full chain of `BU-E2E-002` and the cross-turn multi-tab independent case of `BU-E2E-003`, and merges in the high-risk representatives of `BU-E2E-001/005/006/007/008/009/010`; the second batch adds the subagent runtime boundary of `BU-E2E-012` and the dual-session × dual-tab × permission-routing of `BU-E2E-016`. `BU-E2E-004/011` and the remaining branches of each partial case stay `missing`; formal WDIO coverage must not be inferred from unit or manual smoke.
- Before formal promotion, manual review, fixture check and isolated replay must complete; single-spec container admission is done only when a Docker preset is needed.

## First-batch implementation and verification record

- Candidate spec: `packages/desktop/test/e2e/conversation-session/browser-use/manual-review/pending/conversation-session-browser-use-iab-full-chain.test.ts`
- Multi-tab lifecycle spec: `packages/desktop/test/e2e/conversation-session/browser-use/conversation-session-browser-use-iab-multitab-lifecycle.test.ts`
- provider replay: 4 case-local fixtures for title, bootstrap, action and final; the local HTTP port is backfilled dynamically by the user marker and only loopback URLs are accepted.
- replay continuation matches the success marker by the latest `user/tool_result`; fabricating false positives from same-name strings in assistant tool code is forbidden; the permission helper clicks the unique `allowOnce` only once per stage, so rapid consecutive calls cannot mis-approve the next permission card.
- 2026-07-19 passed fixture check, E2E TypeScript check and macOS Electron isolated replay. The real chain covers two build-mode MCP "allow once" approvals, a real IAB guest, unique-visible fill on moving input, strict duplicate/overlay rejection, CUA type after the host Composer grabs focus, DOM locator click, explicit image and turn-end image, conversation switch keep-alive, free sizes, 50%, Desktop zoom `+2/-2`, and conversation image cold restore.
- The multi-tab case uses 6 case-local fixtures, covering first-turn A/B + `finalize({keep:[A]})` handoff, normal `turnEnded`, second-turn independent `tabs.list()`, `tabs.get(A)` by URL/stable id, page-state continuity and explicit `close(B)`. The isolated replay's product assertions pass consecutively (latest report `1 passed / 0 failed`); WDIO's delete-session teardown still times out and makes the process exit code 1, kept as a runner infrastructure problem and not written as a product case failure or a full passing gate.
- The dual-session × dual-tab case has completed fixture/typecheck and entered isolated replay: both A/B Browser permissions recover with task switching; after approving foreground B first, B really creates two IAB tabs, returns two stable ids/correct URLs and completes. The 2026-07-19 runtime logs and provider capture further confirm: after switching back to approve A, permission routing, Node REPL and tool result injection all work; the real failure point is that after the test then switches back to B, background A's first `tabs.new()` has attached the guest, but `summary()` reads the hidden `<webview>`'s `window.innerWidth/innerHeight=0` and throws `invalid viewport`. The fixture only accepts success markers, so the wrong tool result's continuation then shows as a `Missing Fixture` retry, masking the original failure.
- After the fix, `BrowserGuestManager` uses the same window's most recent valid natural size (800×600 when there is no history) as the transient CDP viewport when the natural viewport is 0×0; after the renderer really `attachGuest(active=true)`, the host natural size is restored, and transient clear is serialized with explicit viewport set/reset. The isolated replay report `desktop-e2e-20260719-092055-600` shows the product result `1 passed / 0 failed` (4.89s), with A/B two tabs each, four different guest webContentsIds, URL/page state and side pane isolation all passing; WDIO `DELETE session` teardown still times out and makes the command exit code 1, recorded separately from the product assertions.
- The subagent boundary case uses 8 case-local fixtures, and the isolated replay product assertions show `1 passed / 0 failed` (2.38s): the child's ordinary Node REPL returns 42; the main Agent's cached Browser documentation, capabilities, tabs, cached Tab and re-bootstrap are all uniformly denied in the child scope, and the first real provider-visible error contains no internal stack; after the child completes, the main Agent reuses the same renderer webContents/Tab and writes successfully. WDIO `DELETE session` teardown still times out and makes the command exit code 1, recorded separately from the product assertions.
- This dual-image case explicitly uses a normal context window: manual-review's 240-token auto compact removes historical tool images under the existing media budget, which is mutually exclusive with the "both explicit image and turn-end image persist" semantics. Browser compact continuity still needs an independent case and is not fake-covered here.
- Still in `manual-review/pending`: manual visual review is not done; BU-E2E-003's human/stale/abnormal-terminal branches, BU-E2E-004/011, and BU-E2E-002's `press/response meta`, BU-E2E-005's iframe/OOPIF and focus-token drift, BU-E2E-006's iframe/navigation race, BU-E2E-007's show/activate/reset, BU-E2E-008's extreme values/exit-re-entry, BU-E2E-009's pointer/four-edge pixel human review, and BU-E2E-010's failure/stop/over-budget/two-consecutive-turns still await later cases.
