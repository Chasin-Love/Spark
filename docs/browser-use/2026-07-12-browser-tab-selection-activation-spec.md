# Browser Tab Selection, Activation and Operation Preflight Spec

> Status: product semantics confirmed. This doc supplements `2026-07-12-browser-tab-process-lifetime-spec.md` and defines the consistency between "which tab the model picks" and "which tab the user sees"
> in multi-tab scenarios. Selection and transparent restore of suspended tabs are further governed by
> `2026-07-31-browser-tab-residency-budget-spec.md`.

## Feature/change summary

| Field        | Decision |
| ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Change       | `browser.tabs.get(id)` changes from pure object binding to "bind + activate"; a foreground scope shows the target tab, a background scope only records the active state |
| Model preflight | Each logical browser operation batch first returns `tabs.list()` on its own for the model to observe; the next JS call then confirms the target by id/url/title and calls `tabs.get(id)` |
| User-visible result | After get succeeds, the target browser-use tab becomes the current side-pane active tab and the right sidebar expands |
| State owner  | main `BrowserGuestManager` holds the selected tab; the renderer side pane holds the foreground visible tab |
| Out of scope | Repeating list for every locator/snapshot action after the target is confirmed in the same JS cell; adaptive renderer budget |

## Clarification log and fixed boundaries

| Requirement | Fixed boundary | Reason |
| ------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `tabs.get` should activate the tab | Every get sends an explicit `activateTab` backend command | Must not just return a Tab object inside the agent while the UI still shows another page |
| Multi-tab is easy to get wrong | For each logical operation batch the model must re-list→observe results→match→get | Must not rely on the previous turn/cell's `globalThis.tab` or array position; a silent SDK-internal list does not count as the model having observed |
| "Every operation" granularity | Preflight before a logical batch starts; consecutive actions after the target is confirmed in the same cell do not repeat | Keeps auditable tab-selection evidence while avoiding a pointless round trip for every locator action |

No undefined product branches remain.

## Boundary decisions

| Boundary | Required behavior | Forbidden behavior |
| ----------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `tabs.list()` | Returns the id/url/title of all logical tabs in the current scope (including suspended), with at most one `active`; the semantics of `active` is "which tab a command without tabId lands on" | Restoring all guests for list; several tabs declaring active at once; using `active` as a proxy for "whether the UI is currently visible" (visibility goes through the separate `browserVisibilitySet/Get`) |
| Target matching (model side) | The model first receives the full list result; prefer a stable id, otherwise match by an explicit url/title given by the user or in the latest list | Blindly picking `[0]`, `at(-1)` with multiple tabs, silently choosing inside the same unobserved cell, or reusing a global tab of unknown origin (this row only constrains model disambiguation and does not apply to the system fallback in the next section) |
| `tabs.get(id)` | Verify the logical id still exists; if suspended, first restore single-flight, then notify the backend to activate, and return the Tab only after success | Only constructing a local object without updating the UI; silently creating a blank page for a tab that failed to restore |
| Activation side effect | Update the main selected tab and mark other tabs of the same scope inactive; show/expand the target view only when that scope is in the foreground | A background conversation preempting the current workspace/session UI; still performing page actions after activation fails |
| Subsequent actions | Execute with the exact tabId returned by this get | Degrading to the "current default tab" or a cross-scope tab |
| `tabs.selected()` | Only reads the current effective active; it is not a substitute for an explicit user selection | Treating the return value as the basis for model multi-tab disambiguation, or using it to skip the list→match→get preflight |
| System effective active | With no explicit selected, main falls back to a single active in a fixed order (see next section), so the `active` of `tabs.list()` matches where a command without tabId lands | Treating that fallback as the basis for the model's target selection; overriding an existing explicit selected with the fallback |

### System Effective Active Fallback (Not Model Target Selection)

The positional guessing forbidden by the "Target matching (model side)" row above only constrains **model-side disambiguation**. It does not apply to the following two places, which have no
"explicit user/model selection" available and must get a deterministic answer from the system:

- Computing the `active` field of `tabs.list()`;
- `resolveTab()`: where a command lands when it **carries no tabId at all**.

Order of `BrowserGuestManager.effectiveActiveTabId()`, stopping at the first hit:

1. `activeTabByScope` (the result of an explicit `tabs.get` / activation) and that tab is not closed;
2. the tab's self-reported `active` (a human tab before claim only sets `tab.active` and does not write `activeTabByScope`);
3. the most recent unclosed logical tab in that scope (`logicalOwnedTabs(context).at(-1)`).

Stopping at the first hit means the same scope still has at most one `active=true`, and the `tabs.list()` invariant in the table above is unchanged.

**Precondition for step 3**: the scope has neither an explicit active nor a tab self-reporting active. The typical state is a **conversation running in the background**
-- the renderer's `isVisible = pane expanded && tab selected` is always false in the background, so it only reports
`attachGuest({ active: false })`, and both `activeTabByScope` and `defaultTabByScope` are empty. The consequences of no fallback then:
`tabs.list()` reports zero active, and downstream addressing by `active` never gets the turn-end screenshot (see
`2026-07-15-browser-turn-final-screenshot-spec.md`); `resolveTab()` would open a blank tab out of nowhere, making the
`active` reported by list inconsistent with the actual landing place.

**Not allowed**: the model must not use `active` or `tabs.selected()` in place of the `list → match → get` preflight; the multi-tab disambiguation rules of BTA-005 /
BTA-007 are not relaxed by this fallback. The fallback is a safety net for "the system must give a landing place", not a promise that "the last tab
is the one the user wants".

A fallback of the same shape existed in the implementation before this section: the visibility path in `browserGuestManager.ts` and the CLI facade's
`tabs.selected()` (`find(active) ?? at(-1)`) both have this shape. This section writes it down as a cross-layer consistent system semantic,
rather than an independent ad-hoc fallback in each place.

## Domain scope and high-risk cross-products

The main domains are the browser client facade, the browser command protocol, the desktop main tab registry and the renderer side pane.

- list result × user manually switching tabs: the next logical operation must re-list and must not trust the old active.
- multiple agent-created tabs × same URL: disambiguate by stable id or more known facts; no positional guessing.
- active tab × collapsed side pane: an explicit get should still send show/activate so the user sees the page about to be operated.
- background session/workspace × activate event: the renderer may only update the owning tab in the background and must not preempt the current active scope.
- desktop-continuous × web-remote-replayable: commands still go through the shared host; tab state is not pushed into a new layer beyond relay/main.

## Concept map and state owners

| Concept | owner | Evidence |
| ---------------------------------------- | ------------------------------------------------------------- | --------------------------------- |
| list/get facade and Tab binding | `apps/spark-cli/packages/core/src/browser-client/facade.ts` | command trace + core unit test |
| command schema | `packages/shared` and the mirror in `apps/spark-cli/packages/contracts` | runtime schema parse test |
| selected logical tab、scope、visibility callback | `BrowserGuestManager`                                         | manager unit test + response meta        |
| suspended/restoring and guest residency | `BrowserTabResidencyCoordinator` (to be implemented) | residency policy/repository/Electron E2E |
| side-pane active/reveal                  | `applyBrowserUseSidePaneEvent` / `useAppPanels`               | UI state unit test                |
| Model operation rules | browser-use plugin skill/docs/API semantics | documentation assembly test |

## Candidate combinations

| Case    | State                              | Event                | Expected effect                                                                    | Classification                   |
| ------- | ---------------------------------- | -------------------- | ---------------------------------------------------------------------------------- | -------------------------------- |
| BTA-001 | In the current conversation A is active, B in background | `tabs.get(B)` | list→activate B; B active/visible, A inactive | accepted; old implementation was a bug-candidate |
| BTA-002 | Foreground scope side pane collapsed, B already selected | `tabs.get(B)` | Still sends activate/show, re-expanding B | accepted |
| BTA-003 | Conversation X in background, user is viewing conversation Y | X runs `tabs.get(B)`, then the user switches back to X | The backend sets B as X's active and remembers the preference; Y's task, side pane and active tab are all unchanged; after switching back to X, B is shown and actively expanded | accepted |
| BTA-004 | Target closed after list | `tabs.get(id)` | Activate explicitly fails and no operable Tab is returned | accepted |
| BTA-005 | Multiple tabs | New logical operation batch | The first JS returns list; after the model observes it, the second JS does match by id/url/title→get→action | accepted |
| BTA-006 | Target already got in the same cell | Consecutive snapshot/click | Keep using the exact tabId, no forced repeat list | pruned; target did not change across an async boundary |
| BTA-007 | Multiple tabs cannot be uniquely matched | Prepare action | First obtain more visible facts or confirm with the user, do not guess by position | accepted |
| BTA-008 | Target logical tab is suspended | `tabs.get(id)` | Restore the same stable id then activate; the guest id may change; on failure return a typed error | accepted; follows the tab residency policy |

## Accepted assertions and evidence

| Case        | Assertions                                                                                     | Evidence                        |
| ----------- | ---------------------------------------------------------------------------------------------- | ------------------------------- |
| BTA-001/002 | core command order is list→activateTab; manager selected/meta points to B; visibility callback receives B | core + desktop unit tests |
| BTA-003 | callback/active map only applies to the full browser scope; renderer records X's preferred tab but keeps Y in the foreground; after switching back to X, B is restored and expanded even if Y had collapsed the pane | desktop manager + UI scope test |
| BTA-004 | unknown/stale id returns a structured error, no activate callback produced | core + manager unit tests |
| BTA-005/007 | effective documentation explicitly includes the preflight and the ban on positional guessing | browser manifest test |

## Coverage and E2E handoff

- Update `docs/testing/browser-use-coverage-matrix.md`, adding the BCP-053/054/055 activation, background scope and preflight assertions.
- This round proves it mechanically with shared schema, core facade, desktop manager and UI state unit tests, with no new conversation E2E.
- A later real UI E2E can open two pages A/B, show A first, then run `tabs.get(B)` and assert that the B trigger and B webview activate together.
- No new mobile replay snapshot fields; workspace identity, remoteSessionId and owner/lease routing are unchanged.
