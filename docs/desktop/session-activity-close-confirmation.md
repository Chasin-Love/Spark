# Session Activity Quit Confirmation

## Scope

Single-window desktop keeps the existing native quit confirmation, defaulting to cancel. Before actually quitting, if the production backend environment has an active session, prompt first;
only after confirmation does it enter the existing quit cleanup barrier; canceling neither stops tasks nor keeps the tray explicit-quit marker. Windows/Linux close-to-
tray and macOS window-hide keep running and are not turned into quit; worktree creation protection is unchanged. Wiki is not restored.

Each session counts at most once, when `phase` is `prewarming`/`running`, `hasBackgroundWork` is true,
or `hasCompactWork` is true. Background sub-agents, background Bash and workflows follow the session's background work summary;
standalone compact is derived from `activeWorks`. Having only pending interactions, pending commands or other
activeWorks adds no protection. Standalone terminals, paused queues and future automatic tasks do not participate.

## State and lifecycle

The CLI is the owner of the runtime truth. The Host reuses the task-index syncer's existing sessions-index subscription, building no separate tracker
and never inferring from RPC returns, whether a page is open or whether a process is alive. After a full snapshot/delta is applied, the deduped activity count is published;
same-generation recovery keeps the most recently known contribution, and a new runtime generation does not reuse the old summary before its new snapshot. CLI unavailable,
service dispose and Host exit each revoke their corresponding contribution, and an old subscription message cannot revive them. Only count changes are reported.

```text
Desktop input / phone shared-host input -> same CLI owner -> sessions-index
  -> existing Host syncer -> AgentRunningTaskCountChanged -> Main -> confirmAppQuit
```

This round wires up the v4 sessions executed by the local Window Host; tasks on an independent SSH/WSL/Docker Source are not stopped by quitting the local machine,
and their quit-count forwarding is out of this wiring's scope. Existing activity-count consumers like the update window and logout read the same result,
with no redesign of their confirmation and restart entries.

## Acceptance

- SAC01: quitting while a session runs in the foreground prompts; after cancel, the window and task stay alive; after it ends, the activity count returns to zero.
- SAC02: the parent turn has ended but background Bash/sub-agent/workflow still runs, still counting one active session; the count returns to zero when the background ends.
- SAC03: under a terminal phase, a standalone compact starting/ending moves the activity count 0→1→0; other activeWorks are not counted.
- SAC04: snapshot/delta/remove, same-generation recovery, CLI exit/regeneration, old frames and dispose cause no missed counts, no duplicates and no revivals.
- SAC05: only queued input or blocked interactions add no activity count; an old CLI missing the compact field still parses.

The CLI projection is regressed by the existing bootstrap tests; desktop acceptance candidates and run status are in the conversation case catalog/matrix.
Platforms, phones or remotes not actually run must not be claimed as covered from this.
