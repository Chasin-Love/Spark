# Message Stream Display Settings

Two switches under "Agent 能力 → 行为与工具" ("Agent capabilities -> Behavior and tools") independently control what the conversation detail message stream shows:

- `messageStreamShowReasoning`: when on, all reasoning / thought rows show; when off, each assistant turn still shows its first reasoning row and later reasoning is hidden.
- `messageStreamShowTodos`: when on, Todo tool cards show; when off, they do not.

All four switch combinations must hold: the first reasoning always shows; "显示思考过程" ("Show thinking") only controls later reasoning in the same turn, and "显示待办" ("Show todos") controls Todo independently. Setting changes reach the V4 `SessionPane` row render context through the shared settings snapshot; each turn's first reasoning `rowId` is derived by `ConversationTurnGroup` from that turn's full ordered rows, never copying renderer-local visibility state.

"显示思考过程" ("Show thinking") defaults on for new users. The version that changed the default uses
`messageStreamShowReasoningMigrationInitialized` for a one-time migration:

- When an old `setting.json` has no migration marker, whatever `messageStreamShowReasoning` was -
  `true`, `false` or missing - it is uniformly migrated to `true`, and the marker plus result are atomically persisted through the settings service serial write queue.
- Once the marker exists, the on-disk `true` / `false` is the authoritative user choice; if the user turns it off again, later reads and upgrades must not turn it back on.
- A fresh install resolves directly to `messageStreamShowReasoning=true` with migration done; the first normal settings write persists both fields together.

```text
settings read
  |
  +-- migration marker missing --> force reasoning on --> persist marker
  |
  +-- migration marker present --> preserve stored true/false
```

These two switches only trim UI rendering; they do not change the CLI projection, session snapshot, tool results or persisted messages. `ConversationStatusPanel` keeps showing the session progress summary from `plan` / `todoGroups`, unaffected by `messageStreamShowTodos`.

Desktop `desktop-continuous` and mobile Web `web-remote-replayable` reuse the same render rule; the switches take no part in transport, restore, queue or workspace identity decisions.
