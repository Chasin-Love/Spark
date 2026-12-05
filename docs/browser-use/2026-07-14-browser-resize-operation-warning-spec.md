# Weak Warning on resize During Browser Use Operations

## Feature/change summary

| Field                 | Value                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Change                | While a Browser Use operation is in progress, if the user or an external layout causes the visible tab's browser region to actually change size, the web content briefly dims and a non-blocking warning hint shows once at the top of the panel; no hint when the model proactively opens the Browser or does set/reset viewport |
| User-visible surfaces | Desktop browser-use side-pane tab                                                               |
| Existing docs         | `2026-07-10-browser-use-spec.md`、`browser-use-coverage-matrix.md`    |
| Existing code owners  | `browserUseOperationUntil` (side-pane tab), `UnifiedBrowserView` (browser region)                 |
| Out of scope          | interrupting tools, automatic snapshot redo, CUA coordinate correction, main/host/agent protocol changes, phone-side standalone browser runtime |

## Clarification log

| Round | Question         | User answer                                  | Boundary fixed                                            | Follow-up needed |
| ----- | ---------------- | -------------------------------------------- | --------------------------------------------------------- | ---------------- |
| 1     | Timing of "in progress" | consistent with the tab showing the Browser Use mouse-icon animation | directly reuse `browserUseOperationUntil`, no second copy of running state | no               |
| 1     | Which resizes trigger  | any actual size change of the browser region triggers            | use `ResizeObserver` on the current browser content region               | no               |
| 1     | Hint form              | accepted: panel top, auto-dismiss, does not interrupt the operation | use a weak hint, no confirmation required                            | no               |
| 1     | Dedup of consecutive resizes | accepted: at most once per active cycle                  | continuous dragging does not refresh or stack hints                     | no               |
| 2     | Hint not obvious enough | confirm dimming the whole browser page during the hint       | only the web content dims; the hint uses warning semantics; the address bar does not dim | no               |
| 3     | Full-block warning style does not fit Spark | stay noticeable, but return to the Spark visual system | use a neutral popover, warning local accent and `shadow-md`; web brightness is 0.88 | no |
| 4     | Whether model-initiated opening or browser-size changes hint | should not hint "browser size changed, may affect the current automatic operation" | Agent new/show/activate and viewport set/reset are silent; user and external layout resizes still hint | no |
| 5     | When the Browser pane is already visible, whether initialization layout continuing to settle after the model's `newTab` completes hints | still belongs to the model proactively opening the Browser, should not hint | main explicitly marks layout-baseline rebuilding with the operation event after the real tab identity resolves; cannot rely only on `isVisible` changes | no |
| 6     | Whether only the first frame of multi-frame async layout after the operation marker is ignored | still should not hint | the marker opens a bounded layout settlement period; during it each valid observation updates the baseline and extends a short quiet window, and user/external resize alerts resume after settlement | no |

## Boundary decisions

| Boundary         | Decision                                      | Includes                           | Excludes / prunes                       | Source              |
| ---------------- | --------------------------------------------- | ---------------------------------- | --------------------------------------- | ------------------- |
| Active authority | the same `browserUseOperationUntil` as the mouse icon | renewed by later operation events | guessing state from task phase or tool card | user + current code |
| Resize target    | the visible tab's web content region                    | actual width/height changes from window, sidebar or layout | first measurement, zero-size changes from hide/show switches | user + UI invariant |
| Resize source    | only hint changes caused by user interaction or external layout | free-size toggle/input/drag, window and sidebar layout changes | known changes from Agent ready/show/activate and `BrowserViewViewportChanged` | user + platform event boundary |
| Agent layout marker | main only marks Browser commands that open, show, activate or change the viewport with `resetsResizeBaseline` | `newTab`, `activateTab`, `browserVisibilitySet(true)`, viewport set/reset | plain navigate/locator/screenshot/list commands rebuilding the baseline | runtime trace + user boundary |
| Agent layout settlement | minimum settlement of 300ms after the marker; each valid observation during it extends the end point to at least 100ms after that observation, and the total settlement is capped at 500ms | multi-frame resize from the side-pane 200ms animation/width lock and guest mounting | silence across the whole 5s operation active period, unbounded extension, swallowing only the first frame | 2026-07-17 dev runtime trace |
| Frequency        | at most once per continuous active cycle                | the next cycle after active ends may hint again | hint on every ResizeObserver callback     | user                |
| Effect           | web content dims lightly, top neutral popover auto-dismisses | `aria-live=polite`, filter fade in/out, warning icon/accent line | full-block warning fill, address bar dimming, click blocking, confirmation, canceling tools, forced snapshot refresh | user + `DESIGN.md` |

## Domain scope and high-risk cross-products

| Domain                           | Include? | Why it can change behavior                                  | Primary sources                            |
| -------------------------------- | -------- | ----------------------------------------------------------- | ------------------------------------------ |
| UI shell/theme/locale/responsive | yes      | the hint needs to support size changes, themes and Chinese/English | `DESIGN.md`, `UnifiedBrowserView.tsx`      |
| Permission/tool UI               | yes      | active must share the source with the tab-specific browser operation indicator | `useAppPanels.ts`, `BrowserUseTabIcon.tsx` |
| Mobile remote/replayable         | no       | the current IAB pane is desktop UI; no new remote-control state | browser-use parity spec                    |
| Architecture/process boundary    | no       | the existing operation event already provides the needed state, protocol unchanged | `workspaceSidePane.ts`                     |

The high-risk intersection `active × visible × size changed × source` is kept. Theme, locale and platform do not change trigger semantics; they fold through semantic tokens, i18n and the `ResizeObserver` platform capability respectively.

## Concept map and state owners

| Concept              | State owner                                          | Why it matters                     | Evidence                         |
| -------------------- | ---------------------------------------------------- | ---------------------------------- | -------------------------------- |
| Browser Use active   | renderer side-pane tab's `browserUseOperationUntil` | keeps the same time boundary as the mouse-icon animation | icon and warning share the active hook |
| Browser region size  | `ResizeObserver`'s current observation                 | only based on actual content-region width/height changes | observer entry                   |
| Resize source        | Agent platform event or renderer user/layout event   | distinguishes model-known changes from unknown changes | ready/visibility/viewport event + UI action |
| Agent layout baseline version | renderer side-pane tab's monotonic version number | incremented after main explicitly marks a layout command; the target view clears the observation baseline in the layout effect phase and opens a bounded settlement period | `BrowserViewOperation` + side-pane tab local state |
| Agent layout settle deadline | `UnifiedBrowserView` local ref | keeps absorbing model-known resizes during multi-frame initialization; minimum 300ms, quiet 100ms after active observations, at most 500ms total | runtime trace + `ResizeObserver` |
| This active cycle already hinted | `UnifiedBrowserView` local ref/state          | dedups continuous dragging, does not propagate across tabs/cycles | UI test                          |
| Hint visibility       | `UnifiedBrowserView` local state                    | drives both the warning banner and webview brightness; does not enter persistence, snapshot or realtime | `role=status` UI + webview data attribute |

## Dimensions and candidate combinations

| Candidate ID | Active | Tab visibility | Observation               | Expected effect                          | Status                      |
| ------------ | ------ | -------------- | ------------------------- | ---------------------------------------- | --------------------------- |
| BRW-001      | yes    | visible        | width or height change after baseline | web content dims briefly and shows one neutral popover; warning is only a local accent; consecutive changes do not stack; auto-recovers | accepted                    |
| BRW-002      | no     | visible        | width or height change               | only updates the size baseline, no hint                  | accepted                    |
| BRW-003      | yes/no | hidden         | resize / display switch              | no hint; a baseline is established first after becoming visible again | pruned                      |
| BRW-004      | yes    | visible        | observer's first callback            | only establishes the baseline, no hint                   | pruned                      |
| BRW-005      | yes    | visible        | repeated callbacks without size change | no hint                                                | pruned                      |
| BRW-006      | yes    | visible        | locator/CUA executed after resize    | does not change tool execution or snapshot semantics     | ignored (this feature only informs of the risk) |
| BRW-007      | yes    | hidden/visible | Agent new/show/activate              | expands or activates the Browser, but shows no hint and does not dim the web page | accepted                    |
| BRW-008      | yes    | visible        | Agent viewport set/reset             | syncs free-size UI and the actual viewport, but shows no hint and does not dim the web page | accepted                    |
| BRW-009      | yes    | visible        | user resize after Agent changes      | a user change still shows one hint; Agent silence cannot consume this active cycle's hint quota | accepted                    |
| BRW-010      | yes    | already visible | initialization region multi-frame changes after the Agent's `newTab` returns | the operation event opens the target tab's bounded layout settlement period; during it the baseline keeps updating and no hint shows; after settlement, user resize still hints | accepted                    |

## Pruning decisions and unresolved questions

| Decision ID | Pruned combinations       | Guard/invariant                           | Product reason         | Representative coverage |
| ----------- | ------------------------- | ----------------------------------------- | ---------------------- | ----------------------- |
| BRW-P01     | hidden, zero size, first measurement | must have a visible non-zero baseline and a real size delta | avoids tab-switch/initial-mount false positives | BRW-002/003/004         |
| BRW-P02     | later resizes in the same active cycle | `warnedForActiveCycle`               | continuous dragging needs only one weak hint | BRW-001                 |
| BRW-P03     | Agent-initiated new/show/activate | visibility switches synchronously clear the old observation baseline | Browser expansion is part of the model's current operation, and hidden/shown should not hint anyway | BRW-007                  |
| BRW-P04     | Agent-initiated viewport set/reset | `BrowserViewViewportChanged` is an Agent-dedicated sync event; renderer manual updates do not send it back | the Agent already knows it changed the coordinate system and needs no reverse reminder | BRW-008/009              |
| BRW-P05     | Agent `newTab` initialization settlement with the pane already visible | the `newTab` operation carries a baseline reset marker after the command succeeds and the real tabId resolves; the renderer uses a 300ms minimum settlement + 100ms quiet window after observations, and force-resumes alerts at 500ms | `isVisible` stays true, and a one-shot baseline clear can only swallow the first frame, so it cannot be a complete anti-false-positive solution | BRW-010                  |

No unresolved product questions.

## Accepted cases and coverage matrix handoff

| Case ID | Setup                                                          | Action                               | Assertions                                           | Evidence layers | E2E status                                                                          |
| ------- | -------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------- |
| BRW-001 | visible browser-use tab, operation indicator active, size baseline exists | continuously change the browser content region size | webview brightness drops to 0.88; a neutral popover appears at top with a clearly visible warning icon/accent line; no full-block warning fill; address bar and clicks unaffected; both auto-recover | UI state + DOM  | automated: `packages/ui/test/UnifiedBrowserView.test.ts`                            |
| BRW-002 | indicator inactive or tab hidden                                | change the region size                  | no hint appears; becoming visible again only establishes a new baseline | UI state + DOM  | automated: `packages/ui/test/UnifiedBrowserView.test.ts`; hidden desktop smoke to be added |
| BRW-007 | operation active, model creates/shows/activates the target Browser tab | tab goes from hidden/unmounted to visible | a new size baseline is established in sync; no hint appears, web brightness not lowered | platform event + UI state + DOM | automated: `packages/ui/test/UnifiedBrowserView.test.ts` |
| BRW-008 | visible browser-use tab, operation active                       | Agent calls viewport set/reset          | free-size UI follows normally; no hint appears, web brightness not lowered | platform event + UI state + DOM | automated: `packages/ui/test/UnifiedBrowserView.test.ts` |
| BRW-009 | still in the same active cycle after BRW-007/008 completes      | user toggles/inputs/drags free size     | one hint appears and web brightness is lowered                       | UI action + DOM | automated: `packages/ui/test/UnifiedBrowserView.test.ts` |
| BRW-010 | Browser pane already visible, tab exists; target session starts `newTab` | ready/visibility creates the target view first; after the command succeeds, an operation with a baseline reset marker is delivered, and the initialization region changes across multiple frames during the 200ms animation/mounting | no hint appears and web brightness is not lowered during the settlement period; user/external resizes after settlement hint normally | main IPC + side-pane state + ResizeObserver + timer + DOM | automated: desktop operation marker + workspace side-pane reducer + `UnifiedBrowserView` component; runtime trace |

```text
main newTab                  renderer side pane                 target view
    | ready / visibility ---------->| mount + first baseline -------->|
    | newTab result(real tabId)      |                                |
    | operation(reset baseline) ---->| increment baseline version ---->|
    |                                | clear baseline + settle 300ms  |
    |                                |<---- init ResizeObserver #1 ----|
    |                                | update baseline; quiet +100ms  |
    |                                |<---- init ResizeObserver #2 ----|
    |                                | update baseline; quiet +100ms  |
    |                                |                                |
    |                                | settle deadline elapsed         |
    |                                |<---- user/external resize ------|
    |                                | warn once in active cycle       |
```

The coverage matrix gains BCP-183. This interaction does not depend on providers, file fixtures, Docker or replayable recovery; a jsdom `ResizeObserver` fake is used for deterministic component tests, and the dimming data attribute and reduced-motion CSS contract are checked. Real dragging and webview compositing effects are desktop smoke risk items.
