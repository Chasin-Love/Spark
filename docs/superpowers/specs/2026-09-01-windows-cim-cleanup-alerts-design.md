# Windows CIM Process Cleanup and Alert Noise Reduction Design

## Goal

On Windows 10 and above, remove the WMIC process query backend, uniformly use PowerShell `Get-CimInstance Win32_Process`, and converge the Agent process cleanup error alerts to the final retry failure, cutting false alarms of `runtime process tree cleanup incomplete` while keeping the PID reuse protection and the fail-closed safety boundary.

## Non-goals

- No change to the `transport_ready` / `functional_ready` two-phase Helper startup protocol.
- Calling `taskkill /PID /T /F` from a bare PID alone is not allowed; a managed
  `ChildProcess` root handle still held by the Host and confirmed alive counts as independent ownership evidence, not treated as a bare PID.
- No Windows Job Object is introduced; that plan is designed separately.
- The Windows process cleanup deadline is not widened.

## Design

### CIM capability

The Local Host maintains the PowerShell/CIM capability state across its lifetime. The first full CIM query completes the real capability confirmation and caches the result, with no extra probe process launched; the capability probe must verify the real callability of `powershell.exe` and `Get-CimInstance Win32_Process`, not just the executable's existence.

The capability state distinguishes at least:

- `cim`: the current Host can execute CIM queries.
- `identity-unavailable`: PowerShell is missing, blocked by policy, or unavailable for this query round.

A hard failure may be cached for the Host's lifetime; a single timeout must not permanently pollute later cleanups, and the next round's retry must still be allowed.

### Process snapshot and force verification

At the start of Agent cleanup, run one asynchronous full CIM query, build an index by PID, and save `pid`, `parentPid` and the normalized `CreationDate`. Descendants are derived only from this snapshot and the managed root lifecycle.

After the graceful exit wait, the force stage must still run a targeted CIM identity recheck on the snapshot's known roots/descendants. A descendant may only get `taskkill /PID /T /F` when both PID and CreationDate match; on query failure, timeout or identity mismatch, stay fail-closed. The root has one more restricted exception: when cleanup has not entered `unverifiedRootOnly`, and the original `ChildProcess` held by the Host still has `exitCode/signalCode` both `null`, the handle can signal and the PID is confirmed alive, that root alone may get a graceful `/T` or a deadline `/T /F` fallback. This exception must not rediscover or claim descendants along the root PID, nor add unverified descendants to the `/F` targets.

```text
Host init
  -> CIM capability (cached)
  -> cim / identity-unavailable

Agent spawn
  -> one full CIM snapshot
  -> PID index + parent links + CreationDate

cleanup
  -> EOF + graceful taskkill
  -> targeted CIM identity recheck
  -> exact match: taskkill /PID /T /F
  -> managed root handle still live: root-only /T /F fallback
  -> unavailable/mismatch descendant: no bare PID force, observe deadline
  -> unverifiedRootOnly: no handle fallback, observe deadline
```

### Alert policy

`cleanupManagedProcessWithRetry`'s first failure only logs a recoverable `warn` and keeps the original error; when the retry succeeds, the final cleanup counts as successful with no error alert. Only when the retry also fails is one final `error` logged, with the final error kept as the return value.

## Acceptance criteria

1. Neither code nor tests launch `wmic.exe` anymore.
2. A missing WMIC no longer produces a `wmic.exe ENOENT` warning.
3. When PowerShell/CIM is available, the full snapshot, targeted identity recheck and force behavior stay correct.
4. The `identityVerification: "unavailable"` / `unverifiedRootOnly` paths stay fail-closed, sending no bare
   PID `/F`; the managed live root handle exception only applies to the root, never spreading to unverified descendants.
5. A first cleanup failure followed by a successful retry produces no final error; two failures produce exactly one final error.
6. The related Windows unit tests and Agent process manager unit tests pass.
7. Regression tests cover the managed root-only `/F` fallback when the targeted CIM recheck fails, and
   no root `/F` at all under `unverifiedRootOnly`.
