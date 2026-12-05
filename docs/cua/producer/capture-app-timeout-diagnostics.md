# capture_app Timeout Diagnostics Contract

## Background

macOS `capture_app` walks the target window's Accessibility tree in the Helper's async worker. When the target app
is briefly unresponsive, the AX tree is too large, or the worker queues up, the call is cut off by an 8-second wall-clock fence. The old error was only
"exceeded the 8 second wall-clock deadline", with no way to tell whether it was stuck in window resolution, the first AX warm, the window tree, the menu tree,
or a specific AX attribute read.

## Goals

- On timeout, carry the most recent structured diagnostic in the MCP error, so the model I/O trace can be used as evidence directly.
- The Helper also writes the same diagnostic into the controlled `--exit-log`, covering product launch modes where LaunchServices discards stderr.
- The native diagnostic only records the phase, the last AX operation, node count, elapsed time, PID and window id; it must not record control text,
  clipboard, tokens, sockets, window titles or other user content.
- A normal fast capture writes no log; only a timeout writes one line, avoiding disk writes proportional to message traffic.

## Diagnostic fields

`captureAppDiagnostic(pid, windowId?)` is an additive native ABI, returning from the most recent matching capture:

- `phase`: the current/final phase, e.g. `capture_lock`, `window_resolve`, `tree_traversal`,
  `menu_traversal`、`native_complete`。
- `last_ax_operation`: the operation name recorded before entering the AX API that may now be blocking.
- `nodes_visited`: the number of AX nodes whose read had started.
- `elapsed_ms`: monotonic-clock elapsed time since N-API admission, including libuv queuing.
- `deadline_exceeded`: whether the native absolute deadline had been crossed when the diagnostic was read.
- `pid` / `window_id`: only used to bind the diagnostic to this request, containing no authorization material.

When the diagnostic ABI is missing, returns an invalid shape, or its read throws, the original timeout error must still return normally; the diagnostic path must not change
`capture_app`'s failure semantics.

## Log location

Both the Spark product and standalone pass `--exit-log <socket>.exit.log` when launching the Helper. The Helper appends one line per timeout,
`[capture-app-timeout] ...`; the original error text also carries the same field summary, so even if the log file is cleaned up by the system, the model
trace still keeps the diagnostic.
