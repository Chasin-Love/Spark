# Candidate panel scroll position

Applies to the candidate panels triggered by `@`, `$`, `#`, `/` in the input box (the shared `MentionPanel`).

## Rules

- The list only auto-positions when the "selected item identity" changes. The identity has three parts: trigger char and query, selected index, and that option's row key.
  - Arrow keys move the selection: position, keeping the selected item in view.
  - Typing a keyword again: the selection returns to the first item and the list returns to the top.
  - When a preceding group finishes loading and the first item becomes the new group's first item: position to the first item and reveal its group header.
- When candidate data refreshes but the selected item identity is unchanged (for example a background task state change triggers `state:projects`): do not touch the scroll position. After the user wheels to the middle, they stay there after the refresh.
- When the file and task groups refresh under the same query, keep showing the last successful result and replace it wholesale when the new result arrives; do not switch back to a loading placeholder during the refresh. First load, a new query and errors still show the loading placeholder.

## Acceptance

`packages/desktop/test/e2e/ui-shell/composer/chat-input-mention-navigation.test.ts`
the "keeps the wheel scroll position when candidates refresh" case:

1. Put 40 files with the same prefix in the workspace, type `@prefix` to get a long list.
2. Wheel-scroll to the middle for real; remove the last file via `.zcodeignore` (so the refresh result differs from before), then broadcast `state:projects` through the Host.
3. Wait until the list loses that entry (proving the new result replaced it), then assert the scroll position is unchanged and no loading placeholder appeared.
4. Press the down key 15 times in a row; the selected item stays in the viewport each time.
5. Scroll to the middle again and type more; the list returns to the top with the first item visible.
6. Change to typing only `@`; after all groups finish loading, the first group header and first item are in the viewport.

## Background

Feedback ZCT-2122356778527907840 (3.18.2): after wheeling to the middle, the list was yanked back to the top. Two root causes:
The panel used to scroll back to the selected item on every `virtualRows` reference change; and on `state:projects` refresh, the file and task groups were first cleared into loading placeholders, collapsing the list height.
