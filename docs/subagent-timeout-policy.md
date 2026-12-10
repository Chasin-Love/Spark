# Subagent Timeout Policy

## Background

`Agent` / `Task` is the parent runtime's entry for scheduling sub-agents. Spark previously gave
`Agent` a fixed `600000ms` timeout at the tool layer; the current goal is removing this fixed wall-clock limit, so a long-running
but still healthy sub-agent is not judged `tool_timeout` early by the parent tool executor.

## Target semantics

- `Agent` / `Task` sets no fixed tool execution timeout.
- A foreground subagent ends when the child runtime itself completes, fails or is cancelled.
- Cancellation signals like the user stopping the parent turn, a parent turn abort or process exit still reach a waiting
  `Agent` / `Task` call.
- A child session's setup, persist, resume and `onSessionReady` waits all belong to the foreground call's
  cancellable, inactivity-detectable lifecycle; Ready is only the publication barrier of `SubagentSpawned`, not the
  install boundary of abort/watchdog.
- A background subagent's lifecycle keeps being managed by `SubagentPort` / the runtime task registry,
  never cleaned up by the tool executor's fixed timeout.

```text
register task -> child setup/persist/resume -> onSessionReady -> foreground/background race -> settle
      ^                    ^                       ^                       ^
      |                    |                       |                       |
      +------------- parent abort + inactivity watchdog -----------------+
```

- On a parent abort or inactivity timeout during the pre-ready phase, the outer `Agent` / `Task` must fail promptly,
  cleaning up the unpublished runtime task, never waiting on for the child to call `onSessionReady` itself.
- After a foreground task turns background, the child tool mirror's `background` provenance must read
  the runtime task registry's current state when each event is emitted; it must not reuse the boolean snapshot from child startup.
  So foreground-phase events carry no `background: true`, and late events after the switch must carry
  `background: true`, allowing the true terminal lifecycle to keep projecting after the parent turn ends.

## Non-goals

- The timeout policy of ordinary tools like Bash, WebFetch, Read and Edit is unchanged.
- The `120000ms` auto foreground-to-background logic is not restored.
- The temporary policy of `subagents.backgroundEnabled` defaulting off is unchanged.

## Implementation constraints

- The tool executor must explicitly support `timeout: { kind: "none" }`, never letting a timeout-less tool fall back to
  the executor default timeout.
- The `Agent` / `Task` provider contract no longer exposes `timeoutMs`, so the model or UI never wrongly assumes
  a fixed 10-minute subagent cap.
- No timeout only removes the wall-clock timer; the parent `AbortSignal` must still cancel a waiting handler.
- The subagent inactivity watchdog must start before child setup begins; the ready wait and completion wait
  must listen to the same task abort signal together, keeping the watchdog-produced `ToolTimeout` reason.
