# Settings resource header actions

The top-right corner of the list groups for Memory, Subagents, Plugins, MCPs, Skills, Commands and Hooks uniformly shows these actions:

```text
[ … ]     [↻]      [New]
 outline   outline   default
  ├─ Import
  └─ Export
```

- Refresh is fixed as a `size="icon-md"` icon button with a Tooltip and an accessible name.
- Import and Export go into a `size="icon-md"` more-actions menu.
- Unimplemented actions (no callback passed) are not rendered; when neither Import nor Export is implemented, the more-actions button is not rendered.
- Implemented actions restricted by the current Scope or environment show as disabled via `*Disabled` props.
- New is fixed at `size="default"`, `rounded-lg`; its order cannot be changed.
- Existing capabilities keep calling each resource's own service/store, with no shared data submission logic.
- Unimplemented capabilities must be hidden; binding an empty `onClick` is forbidden.
- Later implementations only need to pass the corresponding callback to the shared button group to enable.
- The large guidance button in the empty state is outside this spec and can keep following the resource's semantics.
- Desktop, Web and phone widths use the same button order; the container may wrap.
- The Subagents list's read-only refreshes (manual Refresh, the list projection refresh after saving, the background refresh after plugin resource initialization) only make the Refresh button show refreshing, without disabling row controls; a row's controls are only disabled while that row's own save, toggle or delete is in flight. This way a background refresh does not close a model or tier menu the user has open.

## Current capability matrix

| Resource  | Refresh          | Import | Export | New    |
| --------- | ---------------- | ------ | ------ | ------ |
| Memory    | implemented      | placeholder | placeholder | placeholder |
| Subagents | refresh data entry exists | placeholder | placeholder | implemented |
| Plugins   | reload entry exists | placeholder | placeholder | implemented |
| MCPs      | implemented      | implemented | placeholder | implemented |
| Skills    | refresh data entry exists | implemented | placeholder | implemented |
| Commands  | refresh data entry exists | implemented | placeholder | implemented |
| Hooks     | reload entry exists | placeholder | placeholder | implemented |
