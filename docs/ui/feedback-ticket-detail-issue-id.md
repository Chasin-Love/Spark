# Showing the ID on the My Feedback detail page

## Background

After opening a single feedback item under "Feedback / My Feedback", the user needs to send its issue ID to engineering, product or support to locate the problem. The current detail page only shows title, status, submission time and handling progress; the user cannot directly see or copy the ID.

## Goals

- Show the current feedback's ID at the top of the "My Feedback" detail page.
- Provide a copy button next to the ID that copies the bare ID value, easy to paste into a chat, document or admin search box.
- Keep the interaction consistent between desktop and phone Web, without relying on desktop-only APIs.

## Design

- The ID source is `FeedbackTicketDetail.id`; no new feedback service protocol field is added.
- The display copy is `Issue #<id>`; the `<id>` uses a monospace font so long IDs stay readable.
- The copy button sits on the same line as the ID, using `Button`'s `ghost` + `icon-sm` size and `CopyIcon`, matching `DESIGN.md`'s requirements for compact tool buttons.
- The copied content contains only `<id>`, without the `Issue #` prefix.
- After a successful copy, the button's accessible label briefly switches to "copied"; on copy failure a warn is logged through `packages/ui/src/logger.ts`, without calling `console` or `window.zcode` directly.

## Compatibility

- The browser clipboard uses `navigator.clipboard.writeText`; desktop Electron, Web and phone remote control all go through the same Web API.
- When the clipboard is unavailable or the write fails, detail page rendering is not blocked; only a diagnosable log is recorded.
- This change does not touch `clientMode`, `deliveryKind`, task realtime, snapshot, queue or the remote-control restore chain.

## Verification

- Unit tests cover the detail page rendering the ID and the copy button label.
- Run `pnpm typecheck`.
- Run `pnpm lint`.
