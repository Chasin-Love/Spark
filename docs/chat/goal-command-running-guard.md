# Goal Command While Running (current facts)

`/goal` uses V4 `sendGoalCommand`. It keeps the user-visible original command text while also updating goal state inside the CLI; the UI no longer bypasses input admission to call the old `session/goal` directly.

## Rulings

- When the session is ready, `sendGoalCommand` can execute immediately.
- When an active turn exists, the command enters the CLI runtime queue as an independent `sendGoalCommand` identity; it is not rejected, does not jump the queue and does not interrupt the current turn.
- With a held queue it follows `inputRouting.mode = choice`: the user explicitly chooses to keep or clear the existing queue before sending.
- A command executes only when the CLI judges it consumable; the UI does not infer readiness from an assistant line ending, a verification marker or a local timer.
- Goal pause/resume, the stop barrier and automatic continuation are all ruled by the CLI reducer/command handler.

```text
/goal input
  -> sendGoalCommand
  -> active turn?
       ├─ no  -> execute now
       └─ yes -> enqueue as goal command
  -> authoritative queue/goal projection
  -> desktop and mobile converge
```

Current implementation entry: `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/goal-compact.ts`.
