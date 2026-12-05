# windows-runtime-host

The kernel-process ownership boundary of the Windows CLI. The Host handles routing; the native helper exclusively owns Job handles.

Invariants:

- At CLI creation it is grouped via Job attributes and kept suspended; the Host starts it only after installing listeners; if it cannot be hosted, startup is refused.
- stdio passes through as-is; a separate named pipe carries only lifecycle control. The real CLI PID and the helper PID are separate.
- EOF -> 1800ms graceful finish -> TerminateJobObject -> kernel ActiveProcesses=0 -> helper exit.
- A close timeout does not destroy the control connection or release ownership. A later close re-observes the same Job without resetting the native grace.
- Helper or Host crashes trigger cleanup via KILL_ON_JOB_CLOSE / parent process handle and control connection teardown.
- When no empty is received, first confirm the helper exited, then verify read-only by the unique Job name; ownership is released only when the Job does not exist or has zero active members. A failed verification keeps ownership, retried on the next active request.
- Nothing is persisted or migrated for sessions, and ownership is not re-claimed via PID/PPID queries.
