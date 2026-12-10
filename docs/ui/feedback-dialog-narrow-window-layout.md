# Feedback dialog narrow-window layout

## Background

The desktop main window's minimum width is 480px. The feedback dialog (`FeedbackCenter`) is `100vw - 2rem` wide in a narrow window.
Button copy in UI languages like Japanese and Russian runs about twice as long as Chinese, e.g. the three bottom buttons:

| Language | 我的反馈 | 取消 | 提交反馈 |
| ---- | -------- | ---- | -------- |
| Chinese | 99px    | 51px | 79px    |
| Japanese | 181px   | 91px | 161px   |

## Problem (fixed)

With the main window below about 535px wide, the Japanese feedback dialog's content is 501px wide, wider than the dialog's visible 446px:

- Initially the right side is clipped, and the close and submit buttons show only partially.
- After focusing a right-side control, the browser scrolls the dialog content 55px sideways, cutting off the left side.

There are two layers of cause:

1. `DialogContent` is `display: grid` but declares no column tracks, so the implicit column is `auto`,
   which children can pry open with their min-content width beyond the dialog's own `max-width`.
2. None of the feedback dialog's three bottom buttons shrink: the 「取消 / 提交」 button group is `shrink-0`, and 「我的反馈」, despite
   declaring `min-w-0`, also fails to shrink because the `Button` base style carries its own `shrink-0`. Once the copy lengthens, the row's
   minimum width exceeds the dialog width. The dialog's `overflow: hidden` only hides the overflow; focus can still scroll it.

## Rules

- `DialogContent`'s column track is fixed at `minmax(0, 1fr)`: the dialog content width never exceeds the dialog's own width,
  and long content wraps or truncates inside its own elements, never prying the dialog wider.
- The feedback dialog's bottom action row must be fully visible in every supported UI language at the 480px minimum window width:
  - The 「取消 / 提交」 primary actions never truncate.
  - 「我的反馈」 is a secondary entry: it declares `shrink` explicitly, truncating its text and keeping the icon when space runs out,
    with the full copy shown via a `title` hint.
- At any window width the feedback dialog's `scrollWidth` must equal `clientWidth`; horizontal scrolling is not allowed.

## Acceptance

- Japanese UI, 480px window: the feedback dialog title, close button and three bottom buttons are all inside the dialog;
  after focusing every control in turn, the dialog's `scrollLeft` stays 0.
- Chinese and English UIs at 480px and 1200px lay out exactly as before the fix.
