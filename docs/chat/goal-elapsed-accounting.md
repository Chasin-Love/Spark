# Goal Elapsed Accounting

V4 `GoalState` projects the current target's `timeUsedSeconds` and `activeRunStartedAtMs`. The CLI target reducer remains the single authoritative source of accumulated elapsed time; live delta, cold snapshot and the desktop/web renderers all consume the same fields.

Display formula:

```text
active elapsed = timeUsedSeconds + floor((now - activeRunStartedAtMs) / 1000)
paused/terminal elapsed = timeUsedSeconds
```

- The renderer may update `now` with a 1-second interval, but must not write the tick back to session, store, relay or the main process.
- `pauseGoal` first has the target reducer settle the current active interval into `timeUsedSeconds`, then enters paused; the UI then freezes the display.
- `resumeGoal` creates a new `activeRunStartedAtMs`; the historical accumulated value is not reset.
- Terminal states such as verified/failed freeze the accumulated value; it must stay consistent after reopening, cold recovery and mobile replayable recovery.
- When `activeRunStartedAtMs` is missing or later than the current time, only the accumulated base value is shown; it must not produce a negative number or `NaN`.

`pauseGoal` is not equivalent to a generic stop: the former explicitly changes the target product state and can run with no current provider work; the latter only terminates the current run and enters the existing queue hold/disposition flow.
