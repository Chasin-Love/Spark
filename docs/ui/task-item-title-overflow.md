# Task Item Title Overflow

When a Workspace task item's or timeline task item's title exceeds the available width, do not show a `...` ellipsis.

Implementation rules:

- Titles stay single-line, so long titles do not stretch the sidebar task list taller.
- Only when the browser's real layout satisfies `scrollWidth > clientWidth` is the right fade mask enabled; fully visible short titles mount no mask.
- Re-measure after the title or container resizes: add the mask when it goes from no-overflow to overflow, remove it when it returns to fully visible.
- The overflow part uses the same right fade as the grouped task row, keeping text continuity.
- After the mouse hovers the whole task item for 1 full second, an overflowing title switches to a one-way seamless marquee: the track content is "full title + fixed gap + title copy". Scrolling continues while the mouse is over the row's time, status or action areas; leaving the row during the wait or the scroll cancels the wait and immediately returns to the static state.
- After the marquee moves one "full title width + gap", the title copy lands exactly back at the original title's start; hold this frame for 2 seconds, then reset straight to the start frame and continue the next round. Because both text copies are identical, there is no visual reversal or jump.
- Marquee speed is computed from the full title width, avoiding large speed differences when different-length titles use a fixed duration; on mouse-out the title's start position and right fade are restored immediately.
- The static state only fades on the title's right; within 150ms after the marquee starts moving, the left fade is restored, so text leaving on the left and entering on the right never shows hard-cut edges.
- When the first title copy's tail reaches the left edge, the left fade disappears immediately, with no fade-out transition inside the 24px gap between title and copy. While the copy enters, aligns and then holds for 2 seconds, only the right fade remains, keeping the title start fully visible. After the cycle reset, the left fade returns with the next round's movement.
- The title copy must set `aria-hidden`, so assistive tech does not read the task name twice.
- Under `prefers-reduced-motion: reduce`, the marquee is disabled and only the static fade remains.
- The task name does not render the native `title` attribute; on hover only the marquee shows the full content, so no browser tooltip covers the title.
- The fade applies only to the task title text itself, not the right-side time, change summary, permission label or hover action buttons.
- The Workspace header task name does not use this rule and keeps the original `truncate` / `...` truncation.

This constraint applies to both the desktop sidebar and the mobile Web remote task list, because both ends reuse the same `TaskListItem` UI.

The grouped task row reuses the same overflow measurement and fade components, avoiding different title truncation semantics across the default list, timeline and grouped view.
