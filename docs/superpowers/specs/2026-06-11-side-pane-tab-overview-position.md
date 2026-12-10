# Side Pane Tab Overview Entry Position

## Background

The side pane tab bar already has an overview entry for searching open and recently closed tabs. The entry used to sit in the right tool area of the tab bar with a search-style icon, and its visual hierarchy sat too far from tab navigation itself, like the "add tab" button.

## Goal

- Move the tab overview entry to the left of the side pane tabs, making it the lead entry of tab navigation.
- Change the entry icon to `ChevronsDownIcon`, expressing "expand / view tab list".
- Keep the existing search, switch, close and restore-recently-closed-tab behavior unchanged.
- When tabs overflow horizontally, show a gradient mask only on the side that can still scroll, per the current scroll position.

## Non-goals

- Does not change the side pane tab data structure.
- Does not change the add-tab menu's position or options.
- Does not change mobile side pane layout semantics.

## Verification

- TypeScript typecheck passes.
- Lint passes.
- The entry still uses existing i18n copy like `sidePane.tabOverview` / `sidePane.searchTabs`.
