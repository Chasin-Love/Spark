# Project Sidebar Width Stability

2026-09-11 user feedback: "显示更多" ("show more") flickers continuously while idle and sits too far right; this entry supplements the virtual-project spec's section layout boundaries.

The single-column width of the project/task sections is decided by the sidebar's available width. Task titles and their marquee copies must not widen a section; title overflow is managed by the original TaskTitleOverflowText, and the page count stays managed by ProjectTaskRows. The width and horizontal position of the pagination entry stay stable. The 2026-09-15 [pagination typography spec](../../ui/sidebar-show-more-typography.md) already settled plain lists at 5 items per page with text indent kept; this regression follows that later spec and no longer requires the old centered layout or 20 items per page.

```text
sidebar available width -> section column width -> title overflow detection -> title copy
                   ^                         |
                   +------ no reverse widening ------+
```

The fix constrains the Grid single column's minimum width in the project-sidebar UI module; it reuses the original column gap, collapse, task titles, pagination and data owner, adding no state, observer or timer. Desktop and mobile share this layout layer; the continuous / replayable and Host / CLI data links do not change.

Acceptance VP-WIDTH-01 (accepted / pending): a real Electron renderer uses a synthetic task index with an isolated HOME, 25 mixed long/short titles each in the project and task sections; no provider requests. Observe one time window while idle: no horizontal overflow in sections, button widths do not jump, and the pagination entry does not shift horizontally; click "显示更多" ("show more") step by step to expand 5 -> 10 -> 15 -> 20 -> 25. Check light and dark themes and normal/narrow section widths. The synthetic index only serves layout and pagination; it does not prove session restore or CLI sync.
