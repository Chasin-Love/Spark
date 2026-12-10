# Desktop local crash archiving

The Desktop main process configures the crash dump path early at startup and keeps two chains in parallel:

- ARMS receives native crashes and Electron main exceptions for production monitoring (`appARMSBootstrap.ts`)
- A raw minidump is additionally archived locally for user or developer troubleshooting (`desktopCrashCapture.ts`)

The ARMS crash collector scans every dump in the `live` directory. To stop descendants or external programs that inherited
Crashpad from mixing dumps like `hdc`, `plugin-container`, and `chrome-headless-shell` into Spark
health metrics, `beforeReport` first keeps only events whose `binary_images` contain the current Spark product executable; but a binary
hit alone cannot prove a main process crash. Dumps without an explicit `native_dump_process_role=main` are marked
`native_dump_unattributed`: the raw diagnostic events stay, but they do not enter App Crash / Crash-Free, so
helper/utility crash loops sharing an executable on Linux/Windows cannot pollute the product stability metrics.
The role must come from the Crashpad dump's structured annotations: `@arms/rum-electron`'s crash collector
must locate the Crashpad info from the minidump stream directory and read along the annotation's RVA references
`process_type` / `ptype`, passing them through as the event's `meta.process_type`; the app side then normalizes `browser` to
`main`. It must never scan the whole dump guessing adjacent key/value bytes; same-named bytes not referenced by the Crashpad annotation structure
are always ignored.
The event's `meta.process` is only the app name and cannot fall back as the process role; when the role is missing or unparseable it must stay
`native_dump_unattributed`。
Trusted executable names take both the product app name and `basename(process.execPath)`: production builds usually have both the same;
local development runs actually use `Electron`, and Linux Preview uses `zcode-preview`, so comparing only
`app.getName()` against dump module names is not enough.
The local `archive` still keeps the raw files; filtering production metrics does not change the local diagnostic chain.

## Directory layout

```
<appConfigDir>/crash/
  ├── live/        ← Electron / Crashpad 实时写入目录（`app.setPath("crashDumps")`）
  └── archive/     ← Spark 额外保留的本地副本
```

`appConfigDir` defaults to `~/.spark/v2/`; with a user-configured custom `dataBaseDir`, the path is `<dataBaseDir>/.spark/v2/crash/` (relying on `desktopEarlyDataBaseDirBootstrap` injecting `dataBaseDir` before crash initialization).

## Local archive retention policy

`archive/` only keeps raw minidumps for offline troubleshooting when production events are not enough to locate a problem; it plays no part in
Crashpad collection or ARMS reporting. To keep historical dumps from consuming user disk without bound, the local archive follows these rules:

- Keep at most the 5 most recent `.dmp` files
- Excluding the newest one, total archive size must not exceed 100 MiB
- The newest `.dmp` is always kept, even if it alone exceeds 100 MiB
- Deleting an old `.dmp` also deletes its same-named `.dmp.json` metadata; if metadata deletion temporarily fails, later cleanups recognize and retry deleting orphaned metadata whose plain `.dmp` no longer exists, and never touch other JSON files
- Cleanup only acts on `archive/`; `live/` stays fully managed by Electron Crashpad / ARMS

Cleanup runs after each archive completes, keeping `.dmp` files from newest to oldest by modification time. This both bounds historical accumulation
and guarantees the latest native crash still has a local raw scene to analyze. If the newest single dump is itself unusually large, the directory may
temporarily exceed 100 MiB: a deliberate exception to preserve recent-crash diagnostic capability, not a strict disk quota.

## Startup order

1. `desktopEarlyDataBaseDirBootstrap`: synchronously reads `dataBaseDir` from `setting.json`
2. `appCrashCaptureBootstrap`: configures `crashDumps` and archives leftover `.dmp` from the previous run
3. `appARMSBootstrap`: initializes ARMS (`collectors.crash: true`)
4. `index.ts`: `app.setPath("userData")` / `sessionData`, etc.
5. `registerCrashEventMonitor`: delayed archiving after renderer / child process crashes (so the live directory being cleaned by the SDK leaves no missing local copy)

## Related files

- `packages/desktop/src/main/desktopDataBaseDirBootstrap.ts`
- `packages/desktop/src/main/desktopEarlyDataBaseDirBootstrap.ts`
- `packages/desktop/src/main/appCrashCaptureBootstrap.ts`
- `packages/desktop/src/main/desktopCrashCapture.ts`
- `packages/desktop/src/main/appARMSBootstrap.ts`
- `packages/desktop/src/main/index.ts`
