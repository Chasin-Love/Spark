# 01 - Host calls fs.watch synchronously on the main thread; one stuck open() froze all RPC

Status: needs-triage

## Symptom

Sending a message after returning from the settings page to the conversation got no reaction at all; the Host only responded again about 73 s later.

## Timeline (`desktop-e2e-20261104145522184-p3406-ab66e8833bcaced1`, macOS)

```
22:56:33.656  the conversation panel remounted, and Git auto-refresh asked the Host to recursively watch two directories (both under the main repo .git)
              Host: await stat → fs.watch() (synchronous) → open() stuck, main thread frozen
22:56:33.857  the renderer started sending, waiting on highspeed-card.prepareTurn → no response
              (the Host logged nothing during this period)
22:57:46.835  watch #1 FAIL (73179.3ms): EINTR: interrupted system call, watch '<main-repo>/.git'
22:58:04.684  watch #2 OK (91027.4ms): its synchronous call only ran after #1 returned, freezing another 18 s
```

## Evidence

- The synchronous call site: `watch()` in `packages/services/src/fileWatcher/fileWatcherService.ts`, where `watchFactory(...)` is `fs.watch`. libuv on macOS first synchronously `open()`s the directory, then registers FSEvents; `EINTR` means `open()` was interrupted by a signal while waiting.
- Both calls started timing at 22:56:33.65 and ended 18 s apart, showing they occupied the Host main thread in turn.
- System log: TCC had already granted this Electron access to the Desktop directory (`authValue=2`), and no new TCC request appeared during the stall; no third-party security software on the machine; no other related records. Why `open()` stuck was not found.
- Across the 140+ desktop E2E runs saved since 2026-10-21, a `file-watcher.watch` over 1 s appeared only this once.

## Impact

One slow filesystem call (network drive, slow mount, huge directory, system stall) freezes all of the Host's RPC: sending messages, the settings page and the task list all go unresponsive until that call returns.

## Handling direction (undecided)

- Move watch setup off the Host main thread; or
- Add degradation to watch setup: failure or slowness only affects Git auto-refresh, never blocking other RPC.

## Source

Found on 2026-11-04 while investigating flaky Native E2E failures on the dynamic MCP branch. The related files are unchanged on that branch, so it was not introduced there; that branch does not fix it. The E2E-side trigger condition is in [E2E home inside the repository](../desktop-e2e-isolation/01-e2e-home-inside-repository.md).
