> Retired: the conversation tool-grouping capability has been removed. For current behavior see [Tool Display Rendering](../ui/tool-display-rendering.md). The design history below is kept only.

# Changes Tool Call Grouping

## Release status

The feature is implemented and off by default in user settings. "Group file changes" in Settings persists as the app-level
`toolGroupingChangesEnabled`; when missing, `ENABLE_CHANGES_TOOL_CALL_GROUPING=false` is the fallback. When off, the production UI
keeps the original consecutive Write/Edit/ApplyPatch tool rows. The Changes renderer, responsive summary, and focused tests are kept,
with no new session, protocol, or runtime state.

## Goals

Consecutive file-writing `ToolCallRow`s group into one `Changes` parent group in the conversation UI. The parent group is only a display
node of the shared renderer, adding no protocol, runtime, persistence, or replayable state; the original Write/Edit/ApplyPatch
remain as children with their full diffs, errors, and snapshot field notices.

## State and timing

```text
Write/Edit ── Write/Edit ── Write/Edit ── visible non-file-write row
     └──────── Changes: in_progress ────────┘
                                             └─ Changes: completed
```

- The parent running state is decided only by visible stage boundaries: at the last visible chunk of the running work segment it is
  `in_progress`, otherwise `completed`.
- A child's running/completed/failed/stopped does not decide the parent state in reverse; errors show only on the corresponding child.
- Hidden non-first reasoning is not a boundary; visible reasoning, Explore, Terminal, Agent, body text, and other visible
  tools all end the current Changes.
- The parent key/tool id anchors the first real file-write row; a new child must not rebuild the parent component or lose expansion state.

## Summary contract

| Parent state | Expanded state | Summary                                                                          |
| ------ | -------- | -------------------------------------------------------------------------------- |
| Running | Collapsed     | `Changes · N files · Editing/Writing <file chip> <diff count>`; the latest snapshot scrolls vertically |
| Running | Expanded     | `Changes · N files`                                                              |
| Completed   | Expanded     | `Changes · N files`                                                              |
| Completed   | Collapsed     | multi-file: `Changes · N files · <file chips>`; single-file: `Changes · <file chip>`      |

When a running Write/Edit has entered the group but the streaming JSON has not yet provided a parseable file path, the parent summary shows
`Changes · N tools`, where N is the current group child count. This phase must not show a dangling separator or `0 files`; after expansion
the original child stays, even though the file path has not arrived and only `Writing`/`Editing` can show for now. Once the path arrives, the parent summary switches
to the normal file summary.

- File count dedups by normalized full path, order by first appearance; when a single Edit carries multiple file summaries, flatten first,
  then dedup together with the other children.
- When the completed collapsed state has exactly one unique file, omit `1 file ·` and show the file chip directly; this is the single-file summary's lean exception.
- The completed collapsed state first renders the full file chip list, then keeps as many leading chips as the summary's actual available width allows,
  showing `+N` for the rest; `ResizeObserver` recomputes when the desktop window, sidebar, or mobile layout width changes, restoring
  more files when it widens. The container must never overflow horizontally. Chips reuse the existing file icons, tooltips, and code-preview click behavior.
- In the running collapsed state, use the latest child with a file summary; the action is decided by that child's operation semantics.
- In the running state, `N files` dedups live by the currently parsed paths; action, file name, path, and diff count belong to the same dynamic
  content level, separated only by plain spacing, with no `·` inserted. `·` only separates Changes, the total file count, and the dynamic content.
- The running scroll snapshot must also keep that child's diff count. After the file summary switches, the diff number flips independently at the same
  snapshot tail, never showing the next child's statistics early and never mounting the final value only after the child completes.
- While the parent group is expanded, a child Write/Edit's diff count must keep the entry animation of the first streamed statistics; grouping must not
  degrade the running process into statically showing final statistics after completion just because a child mounted late.
- Expanding immediately stops the parent summary animation and shows the unique file count; the current action is expressed by the child summary below.
- At the minimum window, if the remaining width cannot fit one file chip, the completed state shows only `+N`; E2E verifies the sum of visible and hidden file counts, first-appearance order, and restoration after widening, without assuming a narrow window surely shows the first file.
- The Changes parent group always uses the 16px pencil icon; it stays static while running, never switching to a loading spinner.
- The file-chip file name shared by Edit and Changes uses `text-foreground-subtle`; the relative directory keeps using the one-level-lower `text-foreground-subtlest`.

## Multi-client boundary

Grouping only consumes the same final rows projected by desktop continuous or web-remote replayable, and does not change transport,
snapshot, gap, queue, or owner semantics. The shared renderer serves both desktop and mobile Web; narrow screens protect the layout with `min-w-0`,
truncation, and a fixed chip cap.
