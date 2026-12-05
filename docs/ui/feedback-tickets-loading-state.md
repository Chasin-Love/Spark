# My Feedback List Loading State

## Background

Clicking "我的反馈" ("My Feedback") in the feedback window switches to the ticket list page and immediately calls the feedback service to load the current user's tickets. During the first list load, if the content area is empty, the old UI stayed blank and the user could not tell whether a request was in flight or there were no records.

## Behavior

- After entering "我的反馈" ("My Feedback"), as long as the first list request has not returned and there are no cached tickets, a loading state shows in the center of the content area.
- The loading state uses the existing `common.loading` i18n copy and spin icon, centered in the list content area, without affecting the window title, back button, close button or bottom action buttons.
- If the user refreshes with the list already populated, the existing list-bottom loading hint is kept, so existing tickets are not covered.
- After the request completes, the existing logic shows the empty state, list or error hint.

## Non-goals

- Do not change feedback submission, screenshot/log upload, background upload hints or ticket detail behavior.
- Do not add feedback APIs or caching strategies.
