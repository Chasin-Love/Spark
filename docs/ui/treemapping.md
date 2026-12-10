# Treemapping

Treemapping is the right Side Pane's map of the current turn's tool call file activity. It derives data from the current task's assistant message `toolCalls` and does not consume the Git Pane, Git status or Git diff.

## Data and Scope

- The Side Pane `+` menu opens the current turn's live map.
- The Treemapping button right of an assistant message's thumbs up/down opens that turn's snapshot.
- v1 looks at one turn only; no cross-turn accumulation.
- v1 consumes only structured `changes` / path / diff metadata from `bash/shell/exec`, never guessing paths from plain stdout or complex command strings.

## Visual Rules

- Directories are neutral nested boxes expressing only hierarchy, aggregated diffs and directory views; directory area follows the subtree-aggregated `diffCount`.
- Files are leaf boxes: green for added, yellow for modified, red for deleted, blue for view-only.
- File size mainly comes from `diffCount = added + removed`.
- Changes without a diff use the minimum change weight; view-only uses a smaller weight still.
- A deleted file keeps its red historical leaf even after the real file is gone.

## Activity Merging

The same file shows one box per turn, with the event stream kept in the detail area. State priority:

1. deleted
2. created
3. modified
4. viewed

Created-then-modified still shows green and accumulates the diff; viewed-then-modified shows the change color and keeps the views.
