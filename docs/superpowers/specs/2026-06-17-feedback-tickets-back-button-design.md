# My feedback back button design

## Background

The feedback center has two views, "提交反馈" (submit feedback) and "我的反馈" (my feedback). The "我的反馈" page currently has a "新建反馈" (new feedback) button at bottom right that switches back to the submit page, but the page header has no back button where users expect one. After entering "我的反馈" from the submit page, users look for a way back near the title first.

## Goals

- Add a back button left of the title in the "我的反馈" page header.
- The button shows only when the feedback center's current tab is `tickets`.
- Clicking the back button switches back to the `submit` tab, the "提交反馈" page.
- Going back never closes the dialog and never clears the submit page's existing draft state.
- The top-right close button and the bottom-right "新建反馈" button keep their existing behavior.
- Chinese and English aria-labels are supported, compatible with desktop, Web and phone Web small-screen layouts.

## Non-goals

- The feedback center tab state management is not reworked.
- Ticket list loading, refreshing, ID copying, selection highlight and the submit flow are unchanged.
- No feedback page navigation history stack is added; the back button always means from "我的反馈" back to "提交反馈".

## Design

`packages/ui/src/feedback/FeedbackCenter.tsx` stays the feedback center Dialog's tab control layer. Inside the Header, the title area splits into a left title group and a right close button:

- When `tab === "tickets"`, render a `Button variant="ghost" size="icon-md"` before the title text.
- The button icon uses `lucide-react`'s `ArrowLeft`, consistent with the existing icon system.
- Clicking the button runs `setTab("submit")`.
- The aria-label uses new copy:
  - `feedback.center.backToSubmit`: Chinese "返回提交反馈", English "Back to submit feedback".
- The Header keeps `min-w-0` and the title keeps `truncate`, preventing overlap with the close button on long English copy or narrow screens.

Visually the button is a low-emphasis ghost icon button, forming a clear hierarchy with the existing close button: the left back only switches pages, the right close exits the dialog.

## Tests

- Update `packages/ui/test/feedbackCenter.test.ts`:
  - With the tickets tab open, static rendering includes the back button aria-label, `feedback.center.ticketsTitle`, and keeps the close button.
  - On the submit tab the back button is not rendered.
  - Assert from source or rendering that the back button triggers the `setTab("submit")` switch path.
- Run:
  - `pnpm exec vitest run packages/ui/test/feedbackCenter.test.ts`
  - `pnpm typecheck`
  - `pnpm lint`

## Risks and compatibility

- This change only touches the UI header, not the service layer, the feedback ticket API or remote-control state.
- On small screens title and buttons share one row, relying on flex + `min-w-0` to stay compressible; the close button stays pinned right.
- If the user returns to submit via the bottom-right "新建反馈", behavior is unchanged.
