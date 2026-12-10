# Session notice for an unexpected background runtime exit

## Background

The main session and all subagents of one workspace run in the same runtime process (app-server). When the process exits unexpectedly
(for example on Windows when the system commit memory is exhausted, exit code `0xE0000008`, with no stderr written):

- The desktop only records `Forge agent process exited unexpectedly` in the log and stability telemetry, with nothing shown in the UI;
- the session pane keeps the old snapshot and reconnects at 250 ms / 1 s / 3 s (reconnecting spawns a new process), while during the reconnect window the capsule timer keeps running and the
  stop button points at an execution that no longer exists; when all three attempts fail, the pane switches to a subscription-error panel while the capsule still shows the running items from the old snapshot;
- cold recovery after reconnect is finalized by the CLI: turns and tool calls are collapsed to cancelled, subagents left by the previous generation are collapsed to `lost`, and the main agent is told
  on the next turn (see [Subagent "Agents left by the previous runtime generation"](../../apps/spark-cli/docs/design/v2/tool/07-subagent.md)).

This page only specifies how the UI explains "what happened"; it does not rewrite session state in the UI.

## State and timing

```text
Old app-server    Host (process manager)                Renderer (SessionPane)
  │ crashes
  ├ stdio closed ──► unavailable ─────────────────────────► store: connecting (old snapshot kept)
  │                                                       └ runtimeOffline: capsule timer stops, stop/cancel entries hidden
  └ exit(code) ──► wait for stderr drain → onRuntimeExited ────► banner (cause + close)
                                                          └ all three reconnects fail: error panel (reconnect) + the same banner
                                 (main lane, terminationKind=unexpected)
                   reconnect spawns new process ─► CLI cold-recovery projection ─────► store: live, capsule/rows show CLI final state
```

- `unavailable` is emitted immediately when the protocol closes; the exit code is only known after the process exits and stderr is collected, so the cause travels in the separate event
  `onAgentRuntimeExited`, not by extending `unavailable`.
- Single writer: session facts still belong to the CLI projection; the banner is display state inside the pane, and `runtimeOffline` derives directly from the subscription state
  (`status !== "live"`), forming no second copy of the running state.

## Behavior

- Event: `IForgeAgentService.onAgentRuntimeExited`, with a payload containing `workspaceKey`, `exitCode`, `signal`,
  `cause`, `exitedAt`. `cause` is classified by `@spark/shared/agent-crash-diagnostic`'s
  `classifyAgentProcessExitCause`, the same rule set as stability telemetry; currently only `native_out_of_memory`
  (Windows `0xE0000008`). Proactive terminations such as reclamation, generation change, and shutdown, and the mcp-status / plugin lanes, are not published.
- Banner: at the pane bottom, same position and style as the "input before restart did not enter the conversation" notice.
  - `native_out_of_memory`: 「后台运行时异常退出：系统内存不足，可能是其他程序占用了大量内存。正在运行的任务和子代理已中断。」 (The background runtime exited unexpectedly: the system is out of memory, possibly because other programs are using a lot of it. Running tasks and subagents were interrupted.)
  - Other: 「后台运行时异常退出。正在运行的任务和子代理已中断。」 (The background runtime exited unexpectedly. Running tasks and subagents were interrupted.)
  - When the subscription enters the error state (all three reconnects failed), the error panel replaces the timeline and its bottom area; the banner re-attaches below the error panel,
    still at the pane bottom, so the cause explanation does not disappear with the timeline. Not at the top: the floating status capsule in the upper right would cover the banner's close
    button. 「重新连接」 (Reconnect) uses only the button on the error panel; the banner does not carry a second one.
  - It disappears after the user closes it, switches to another workspace, or unmounts the pane; a new unexpected exit in the same workspace replaces it with a new one.
- Capsule: on `runtimeOffline`, the timers of the three sections - terminal (background Bash), workflows, and agents - all stop at their pre-disconnect values,
  and per-item stop / cancel buttons are hidden. All three kinds of running items execute in the runtime, whose target execution no longer exists; the cancel on timeline cards
  is already hidden by `runtimeReady`, and the capsule stays consistent with it. After reconnect, the CLI cold-recovery projection decides what is still running;
  subagents left by the previous generation are collapsed to `lost` and enter the ended directory.
- Mobile remote control: the remote-service side has no such event and shows no banner; the capsule still pauses timers on the same subscription state.

## Verification

- Desktop E2E (manual-review/pending):
  - ARE-01: after SIGKILLing app-server, the generic banner appears, auto-reconnect spawns a new process, and the banner can be closed.
  - ARE-02: start a background Bash with a replay fixture and keep killing the respawned app-server until the pane enters the error state. Expect:
    the banner still present, the capsule's timer for that Bash no longer changing, and the cancel button gone; after stopping the interference, clicking 「重新连接」 (Reconnect) on the error panel recovers.
- Repeatable scenario (Linux desktop dev build): start a background subagent running a long command in a session, then
  `kill -9` the app-server child process. Expect: the generic banner appears; after reconnect the capsule no longer shows that subagent and the directory shows `lost`; the model
  receives the interruption notice on the next message.
- Out-of-memory copy: the Windows exit code cannot be produced by a real process on Linux; the classification rule is covered by
  `pnpm --filter @spark/desktop test:agent-crash-diagnostic`; when needed, exhaust commit memory on a Windows preview machine to reproduce.
  memory.
