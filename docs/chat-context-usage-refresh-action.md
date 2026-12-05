# Chat Context Usage Refresh Action

## Scope

In the Composer context hover panel, the action slot on the right of the Coding Plan remaining-quota header leads into usage details.

## Behavior

- While a remote quota refresh is in flight, the action slot hides the "更多/详情" ("More/Details") button and shows a loading icon.
- When the refresh leaves loading without an error, the action slot shows a green success check for 1 second.
- After the success check disappears on its own, the "更多/详情" ("More/Details") button returns.
- Quota details can still be shown while a cached snapshot exists; this change only affects the header action slot.
- With a cached quota, an update failure does not take over the content area: the cached quota bar stays, and only a warning-colored info icon appears next to "更多" ("More"), with a tooltip giving the failure reason.
- With no displayable quota, an info notice is used: info icon on the left, user copy in the middle, refresh icon button on the right.
- Failure hints do not show the provider/raw error (such as a timeout code), so background refresh details are not exposed directly in the hover panel.

## Implementation Notes

- The state is encapsulated in `CodingPlanUsageHeaderAction`, so refresh-completion feedback logic does not keep piling into the context panel aggregate file.
- The with-cache error hint is hosted by `CodingPlanUsageHeaderAction`; the no-cache/unavailable empty state is encapsulated in `CodingPlanUsageNotice`.
- A `silent` access refresh keeps `entitlement.loading=false` when a cached snapshot exists, so cached content does not flash back to checking; therefore the hover-triggered refresh icon is tracked by `ChatContextUsage` after the `onAccess` promise and passed in through `refreshing`.
