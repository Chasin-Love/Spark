# Viewing Feedback Processing Progress

## Goal

After submitting feedback, the user can view backend processing status, official replies and the timeline in "My Feedback". Feedback status queries happen only when the user actively enters feedback center pages, avoiding continuous background requests for the feedback list.

## Client Strategy

- At app launch and while the feedback center is not open, the feedback list is not polled in the background.
- When the user opens the "My Feedback" page, `TicketsView` fetches the current user's ticket list.
- When the user selects a feedback item, the detail page fetches that ticket's detail, showing latest status, replies, attachments and timeline.
- When the user clicks the list refresh button, jumps to the detail after submitting feedback, or successfully submits supplementary info, the list and current detail are re-fetched.
- The feedback center no longer pops toasts, desktop notifications or a "My Feedback" unread badge via background polling; the user sees the latest status by actively entering "My Feedback".

## Click Behavior

The feedback entry only opens the feedback center. To view processing progress, the user enters the "My Feedback" list and selects the ticket.

## Backend Contract

The client currently relies on the list API's `updated_at` and `status`, and the detail API's events, comments and attachments. As long as the backend updates the ticket's `updated_at` after the following actions, the user sees the latest progress on the next open or refresh of "My Feedback":

- An admin switches status.
- An admin replies to the user.
- Dispatch, release or other handling actions are written to the ticket timeline.

If the product later needs proactive reach-out again, introduce WebSocket, SSE or message push; do not restore fixed-interval client polling.
