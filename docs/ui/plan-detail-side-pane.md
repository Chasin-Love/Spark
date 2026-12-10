# Plan Card and Sidebar Details

## Goal

An `ExitPlanMode` plan may complete in one shot or grow incrementally through tool input. The main timeline uses a compact plan card to show the summary; after clicking the card or the top-right expand button, the full plan opens in the Side Pane. The main timeline no longer expands in place and does not keep the bottom "expand plan" button.

The plan detail is only a readonly view of the same parent session projection; it creates no session, Agent runtime, owner, lease or command queue. Desktop Electron and desktop Web read the existing `desktop-continuous` projection; phone Web still only reads the existing `web-remote-replayable` snapshot/gap recovery result, and no new remote-control chain is added.

## Confirmed Product Semantics

- The top-left corner always shows "Plan", not the tool's original name or "plan tier".
- The top-right corner shows only copy; no expand, thumbs up or thumbs down.
- The bottom of the body preview floats at `bottom-6` a pill button with the default primary button style, `h-10 pl-6 !pr-4.5`, reading
  "View full plan →", replacing the original header expand button.
- Clicking the non-interactive area of the card or the bottom "View full plan" button behaves the same: open the details in the Side Pane.
- Each `(workspaceKey, parentSessionId, toolCallId)` corresponds to one stable tab; the same plan is reused, and different plans can coexist.
- The tab title is uniformly the localized "Plan".
- The Side Pane shows the full plan, and the main timeline shows only the clipped preview; there is no in-place expanded state.
- The plan card stays strictly at the tool row position of the corresponding `ExitPlanMode` and is not lifted to the end of the assistant turn. When it sits before the final body it folds together with that segment of "worked" history; after expansion it must keep the CLI `rowId` total order.
- A streaming `ExitPlanMode` displays from the first parseable `plan` field; the card shows no line count or streaming count animation, and the details update with the same projection.
- After a terminal state arrives, the last non-empty body is kept; when the snapshot field is missing, the existing full-field load entry still applies.
- The "copy" of the assistant turn-tail action bar aggregates by turn: first copy all assistant body segments, then append the full Markdown of every `ExitPlanMode` of the same turn; it does not read the card's clipped DOM and does not include other tool results. The card's own copy button still copies only that plan.
- The top-right summary gains an independent "Plans" section, listing only `ExitPlanMode` entries of the current effective conversation branch that have reached the `success`, `error` or `cancelled` terminal state and contain a body; streaming, running and waiting-approval states do not enter the directory.
- The plan directory sorts by `rowId` from newest to oldest. Clicking a directory item behaves the same as clicking a timeline card, reusing the same `(workspaceKey, parentSessionId, toolCallId)` Side Pane tab.
- The phone keeps the existing Side Pane drawer; the core entry does not disappear on narrow screens.
- The phone-remote-only `V4ChatPane` must, like the desktop `V4WorkspaceChatArea`, receive
  `onOpenPlanDetail`; after clicking the card or View full plan it only updates the renderer Side Pane state,
  sends no task command, and does not change the `web-remote-replayable` recovery chain.

## State and Sequence

```text
provider tool_input_start / delta / end
                  |
                  v
 shared partial JSON preview (recognizes the plan field)
                  |
                  v
 parent conversation projection
          |                    |
          |                    +--> Side Pane plan-detail tab
          |                         key = workspaceKey
          |                               + parentSessionId
          |                               + toolCallId
          v
 main timeline plan card
   - original tool row position
   - Plan
   - Copy / Expand
   - clipped preview

ExitPlanMode terminal / row.removed / snapshot
                  |
                  v
 renderer plan-directory revision
                  |
                  v
 v4/conversation/plans (CLI full effective projection)
                  |
                  v
 status panel "Plans" directory (newest first)

card click / expand click
   ---> activate or create the stable tab
   ---> expand the Side Pane
   ---> tab keeps subscribing to the parent projection

turn-tail assistant copy
   ---> assistant text segments (original order)
   ---> ExitPlanMode markdown (same-turn original order)
   ---> joined with blank lines and written to the clipboard

switch parent task
   ---> hide / restore the corresponding plan tab by parentSessionId
   ---> create no runtime, change no owner / queue / deliveryKind
```

## State Ownership

| State | Authoritative source | Lifecycle |
| --- | --- | --- |
| Plan body and streaming state | `ToolCallRow` of the parent conversation projection | Follows the parent session |
| Plan directory | The terminal-state `ExitPlanMode` query of the CLI current effective projection | Follows the parent branch; refreshed after edit/retry pruning |
| plan detail tab and the active item | renderer workspace Side Pane memory | Current window; not persisted |
| tab stable identity | `workspaceIdentity?.trim() \|\| workspacePath` + parent session + tool call | Current window |
| Latest non-empty plan body | plan detail component local display fallback | Tab mount period |

## Interaction and Accessibility

- The card uses semantic tokens: `bg-card`, `border-card-border`, `text-foreground*`, and uses
  `rounded-xl` strong module rounding, compatible with all themes.
- No divider shows between the card header and the body; compact spacing maintains the hierarchy.
- The card header uses the `NotepadText` icon, and the icon and the "Plan" title both use
  `text-foreground-subtle`; the two are combined by a `flex items-center gap-2` container.
- The card header height is `h-10`, with content top-aligned by `items-start pt-4 px-4`.
- The whole card is keyboard focusable; Enter / Space opens the details.
- The card keyboard handling ignores Enter / Space coming from internal interactive elements, to avoid the bottom button and the whole card opening
  the same tab twice.
- Copy, View full plan, links and in-body buttons stop propagation and do not open the tab twice; the bottom text button directly uses its
  visible text as the accessible name and does not share the whole-card `aria-label`.
- Icon buttons use the compact `icon-xs` / `icon-sm` sizes and provide localized `aria-label`s.
- A successful copy only changes the button's accessible name and icon, without introducing a persistent toast.
- The body node of the main timeline preview carries `max-h-64`, overflow clipping and a bottom mask at the same time; the first
  `30%` is fully visible and the last `70%` fades out, ensuring the gradient is computed by visible height. An empty plan shows no plan card,
  and the Side Pane still shows the full body.

## Cases and Pruning

| Case | Scenario | Expectation | Decision |
| ---- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------- |
| S06  | A complete `ExitPlanMode` plan | The card compactly shows "Plan" and copy, no line count; the card and the bottom "View full plan" pill button open the same detail tab; no feedback buttons | accepted |
| S07  | The `plan` parameter grows by streaming | The card shows at the first parseable fragment, with no streaming count animation; an open detail grows in sync and is consistent at the terminal state | accepted |
| S08  | The same parent task has multiple historical plans | Each `toolCallId` has an independent tab; repeated clicks on the same plan reuse it; switching tasks hides/restores without crossing workspaces | accepted |
| S09  | Electron, desktop Web, phone Web, light/dark themes and Chinese/English | Shared card and Side Pane semantics; the phone reuses the existing replayable projection and drawer, and starts no extra runtime | accepted |
| S10  | Restart after ordinary assistant replies and `ExitPlanMode` are persisted | The canonical `assistant_response` still recovers by the UI/transcript visible semantics; the plan tool row keeps the full `plan` and displays as readonly interrupted history | accepted |
| S11  | The same turn has assistant body and `ExitPlanMode` | The turn-tail copy content is all assistant body followed by the full plan Markdown; it is unaffected by card clipping and mixes in no other tool results | accepted |
| S12  | Assistant, tool or reasoning output still follows the plan | The plan card stays at the original `ExitPlanMode` row; the "worked" expansion order equals the CLI row total order and is not pinned to the current turn bottom | accepted |
| S13  | The current effective branch has multiple finished plans | The top-right "Plans" lists all plans newest-first; the title takes the Markdown H1/first non-empty line; clicking opens the corresponding Side Pane | accepted |
| S14  | A plan is streaming/in approval, then reaches a terminal state; or edit/retry prunes it | Non-terminal states do not enter the summary; it appears after a terminal state; it is removed from the directory after `row.removed`; a late query does not restore an old plan | accepted |
| S15  | Cold restore, desktop continuous, phone remote replayable | Reuse the same CLI full projection query and shared-host attachment; return the same effective set, adding no runtime, owner, queue or replay branch | accepted |

Pruning: do not take the Cartesian product of `model × permission mode × goal × fork × queue` with plan details, because both details and the directory only read the existing projection and send no session command. `success/error/cancelled` share the same terminal-state filter implementation, which component tests can enumerate; the recovery correctness of remote snapshot/gap stays the responsibility of the existing replayable case, and S15 only proves the query routing and workspace identity are not crossed.
