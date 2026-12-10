# Session Stop Source Diagnostics

Todo103 G13-B; sources `8e3e10df4d`, `ee30f2ad33`.

## Contract

- The Composer stop button is tagged `button`; Esc on the currently focused Pane is tagged `escape`.
- Reuse the existing `canStop`, dialog / consumed-Esc, read-only Pane and foreground execution ID guards; no new stop entry, no command protocol change.
- Both paths - command sent and skipped for no stoppable execution - go through `logger.lifecycle.info`; send failure goes through `logger.lifecycle.warn`. Plain `logger.info` is disabled in production builds and cannot carry mis-stop attribution.
- Log only the source, Session ID and existing foreground execution ID, never prompts, model credentials or message bodies. One stop operation logs once, not per streaming event.
- A log line means "attempted to send the command", not that the Agent accepted or terminated; final state still comes from the existing command ACK / Session projection.

```text
Stop button / unconsumed Esc
             |
             v
Existing Pane / canStop guards
   ├─ Not stoppable -> log skipped, send no command
   └─ Stoppable -> source log -> original stop command (original execution ID)
                               └─ Send failed -> lifecycle warning
```

## Verification

1. Really mount SessionPane, click the Composer callback: the command still carries the projection's execution ID and logs the button source.
2. An unstoppable Session: no stop command sent, skipped source logged.
3. Logger production-branch test: lifecycle is forwarded over the desktop bridge, plain info is not; no desktop bridge throws no error.
4. Existing stop / queue E2E kept, re-verified at final integration; this item does not change desktop continuous or mobile replayable routing and state semantics.
