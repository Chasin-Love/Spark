# 3.16.2 legacy-format lock PID reuse remnant after upgrade

Status: ready-for-human

Filed under: [01 triage record](01-source-server-startup-failure-triage.md) class B, supplementing `e9c1bc2e8b`.

## Symptom

`e9c1bc2e8b` makes the lock record a process identity, and a mismatch means stale. Locks written by 3.16.2 have no identity field and are still judged by `kill(pid, 0)`
(`packages/spark-server-cli/src/runtime/lock.ts:231-249`). After a remote restart, if the old PID now lands on another live process of the same user (e.g. this connection's shell or sshd session process),
the first post-upgrade connection still hits the lock: fallback reports `exited before ready (code=1)`, service mode reports a timeout, until that process exits.

## Confirmed

Probe (reproduced, real module boundary): with this branch's `DataRootLock`, write a 3.16.2-format lock `{pid, acquiredAt, ownerToken}` with `pid` pointing at an unrelated live process of the same user,
and `acquire()` reports `Another Forge Server instance is already running`.

## Why This Round Did Not Change It

`e9c1bc2e8b` intentionally keeps this rule: old locks are judged by PID, so a still-running old Supervisor cannot be preempted by a new version. Changing it needs the tradeoff confirmed first.

## Candidate Direction (to confirm)

Old locks carry `acquiredAt`. The lock holder must have started before acquiring; if the process now on that PID started after `acquiredAt`, the PID was reused and the lock can be judged stale.
On Linux, compute from `/proc/<pid>/stat` starttime and `/proc/stat` btime; on macOS, parse `LC_ALL=C TZ=UTC ps -o lstart=` as UTC (ps prints in the caller's timezone); when unreadable, keep current behavior.
