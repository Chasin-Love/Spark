# Prepare the Database Uniformly Before Entering Spark

Status: implemented 2026-09-14, code review done; automated verification and platform limits are in the [Implementation Review](./database-startup-implementation-review.md). The execution and acceptance checklist is in [Todo 145](../working-memory/provider-refactor/steps/todo-145-global-database-startup-loading.md).

## Goals and Frozen Boundaries

The desktop window first shows a standalone startup page, and the business Root is mounted only after the required local databases and service assembly are complete. This also runs for new users with no workspace. Original migration IDs, SQL, checksums, execution order, transactions and ledger are unchanged; no batch, index, cleanup, empty-database fallback or SQL optimization is added. Provider read-failure protection is kept.

## Startup Dependencies and Ownership

```text
Main creates window + window-scoped Host
  ├─ Renderer standalone startup page ← Main passthrough ← Host startup state snapshot
  └─ Host preparation coordinator (one per window, a single in-flight attempt)
       → resolve the real data path
       → Host Worker: tasks-index.sqlite original migration + required Repo initialization
       → Host-owned Worker loads the bundled CLI storage command: original db.sqlite migration, exits after closing
       → createLocalServices / publish service port
       → ready → Renderer mounts business Root; Main starts the existing scheduler
failed → failed → stay on error page → user clicks retry → new attempt / re-read ledger
```

The Host is the sole owner of startup state and retry; the SQLite ledger is the durable fact of completion. Main only keeps a discardable notification mirror, passes control messages through, records telemetry and schedules processes. State is established over a standalone IPC control plane and must not depend on ordinary services having been published. A Renderer reload reads the current snapshot and does not restart migration. A service port that arrives early is kept, and no business service consumer is built before ready.

Coverage list: TaskIndexRepo, AutomationRepo and OffPeakTaskRepo share the real `getTasksIndexDatabasePath()`; the Worker serially completes the original migration, TaskIndexRepo historical ID/group repair and OffPeak legacy-state repair, then releases the connection. Repos in the Host only reuse the path-preparation result already completed in the current startup and add no persistent marker; a path change goes through the original preparation entry again. SQL in the Worker and business Repos share one implementation.

The session database is resolved by the Agent's `createConfig` / `getSessionDbPath`, and the storage-only entry returns before the Provider Registry, login, MCP, telemetry and business runtime. The execution cwd is an existing real directory; no fictitious workspace is created/bound. A relative `sessionDbPath` is resolved and prepared one by one against the local startup restore/warm-up directories provided by Main (at most three); with no directory, the real fallback cwd is used. Directories are de-duplicated and short-lived Workers run serially to avoid migrating several large databases at once. Distinct physical databases added later are still protected by normal Agent protocol admission. The private preparation protocol first publishes the resolved path for Host sampling; the path does not enter ARMS. The normal Agent still keeps protocol admission per actual physical database, covering later config changes or newly added databases.

Host synchronous SQLite lives in the owning Worker, so the Host event loop can keep sampling and answering. The Main scheduler is deferred until local preparation succeeds, to avoid migrating the same database first. The Host does not publish normal RPC before required service assembly succeeds; warm-up, bot, Wiki and the scheduler do not access unprepared databases early.

Remote SSH/WSL/Docker is not a local startup prerequisite; on connect, the remote Agent storage admission is reused. The phone keeps attaching to the existing shared-host and does not start another Host/runtime; the workspaceIdentity, desktop continuous and phone replayable boundaries are kept. Port attachment during preparation waits for the existing Host to be ready.

## State, Failure and Retry

Phases: `starting → preparing_host_storage → preparing_session_storage → starting_services → ready`, and any phase can enter failed. Database sub-phases: checking / waiting_for_lock / migrating / committing. State carries the startup/attempt ID, a monotonic sequence number, start time, phase, standard error and diagnostic ID; snapshots and events share one source.

**Never auto-retry after a migration failure.** The user first sees the cause and handling advice, and only clicking "Retry" starts the next preparation; repeated clicks while running, requests from an old attempt and late notifications must not create a second executor. Databases already committed are not rolled back, and a failed database recovers via its SQLite transaction and re-checks the ledger. The original exception takes priority over rollback/close/notification exceptions, and atomic rollback of a whole multi-database startup cannot be promised. A checksum mismatch / corrupted database needs diagnostic handling, and repeated clicks are discouraged. If the database is ready and the failure happens in the service assembly phase, prompt to quit and reopen: services are not constructed again in a Host that may be partially assembled, to avoid duplicate background side effects.

The first-state budget at startup is 30 seconds; an external write lock waits up to 60 minutes, and the business busy timeout stays 5 seconds. No automatic process kill or timeout skip is set for long SQL. 10 minutes only shows a waiting hint. An executor crash or a dropped state channel is observable as failure; user quit still uses the existing window/Host cleanup and does not start another migration.

Error classification checks the structured code of the original cause and the SQLite primary code (`errcode & 0xff`): FULL/ENOSPC/EDQUOT, permission, IOERR, CANTOPEN, NOMEM, corrupted database, checksum, lock timeout and unknown exit. Error text is not used to infer a full disk or OOM. FULL can come from a temp disk or a capacity limit, and cannot be ruled out because the main database disk still has space.

Low-space prompt: **Storage space is insufficient or the capacity limit has been reached, so the data update cannot complete. Check the free space on the disk holding the data directory and the system temp directory, free up space or adjust the storage quota, then retry.** The failure page provides the diagnostic ID, copy diagnostics, export logs, manual retry (when applicable) and quit. Copied content contains no Key/account/chat body. The startup page reuses the theme, i18n and responsive conventions, with no fake percentages.

Log export reuses the same export path as the Help menu (`packages/desktop/src/main/exportLogs.ts`) and depends only on the Main process, requiring neither Host nor Agent to be ready, so logs can still be packaged when migration fails. After a successful export Main locates the zip in the file manager; on failure the failure page shows an inline hint, and does not quit the startup page or trigger a retry. The button appears only on the failure page and is disabled during export to avoid duplicate packaging.

## Disk Observation and ARMS

Follows the Todo 145 §9 contract. For each reliably identified storage scope, record `max(0, baselineAvailable - minObservedAvailable)`; it is explicitly named the observed peak drop in available space, not physical bytes exclusive to the migration. By default one async statfs every 2 seconds, at most one query at a time, and slow queries are skipped instead of queued; no directory walks, no reading DB content, no per-sample arrays or disk logs. The SQL Worker is isolated from sampling.

A baseline must precede writes for a full-run peak to be computed; late/failed ones are marked partial or unknown, and unknown values are not filled with 0. Identical scopes share a baseline and multiple scopes are not summed; after rollback the historical minimum headroom is kept, and the terminal state uses the cache and does not depend on the faulty disk being readable again.

The Host sends Main a bounded aggregate snapshot and Main holds the latest summary, so even an executor crash can report observed values. ARMS only sends start, phase, terminal state and the terminal disk summary; this version sends no periodic network checkpoint and implements no cross-restart outbox; killing the whole app midway may lose the terminal state. Records: attempt, duration, status, unified error, sampling quality/staleness; it does not send paths, messages, Keys or all samples.

**Bounded reporting retry is entirely separate from database retry.** Send results distinguish SDK enqueue, HTTP receive acknowledgement and backend queryable. Non-success HTTP and network errors/timeouts may back off a limited number of times, and a stable event ID helps de-duplication; reporting faults do not block startup or the error page. If a cross-restart summary is implemented, the terminal outbox is capped at 64 KiB/7 days, and a write failure on a full disk goes to memory. 100% delivery is not promised when offline, with a full disk and with the whole app force-killed at once.

## Verification and Delivery

Write tests before implementation, isolate temporary databases, do not use real user databases, and do not test 20 GB performance. GLOBALDB-01 to 26 are in Todo 145; new UI cases go to manual-review/pending and are not promoted unilaterally. Must verify frozen-migration compatibility, new/old/already-migrated databases, manual retry, missing first state, lock/commit/cleanup failure, missing disk sampling, SDK failure, reload, service admission and process resource cleanup.

Run the architecture check, typecheck, lint, affected unit tests, the desktop build and the startup E2E. After development, review the actual diff, cross-end boundaries and resource/error paths. Verification not run or blocked by the environment is recorded explicitly, and old tests passing cannot stand for the new startup experience being accepted.

## Boundary Clarifications During Implementation

- The startup-only Repo connection waits for the external write lock inside the Worker, and post-migration repair also uses the startup wait budget; after preparation the connection is closed, and the 5-second policy of business Repos is unchanged.
- `http_received` only means the SDK original request returned HTTP success. The current SDK offers no AbortSignal; a single request not finished in 15 seconds is recorded as unconfirmed, and no new connection is stacked. Explicit failures/non-success HTTP try at most three times. This version implements no cross-restart outbox, so offline or a killed whole app may still have only the start event; delivery is not claimed to be guaranteed.
- A disk summary with no baseline uses a separate unavailable event and is not mixed into the peak distribution as 0.

- Lifecycle review fix: session preparation is also done by the Host-owned Worker loading the storage-only entry of the bundled CLI (virtual stdio control frames). No standalone lock-holding child process is started, and the thread ends with the process when the Host is killed. The child-process lifecycle of ordinary business Agents is unchanged. CLI storage mode does not change the Host process name, and the cwd is passed explicitly to resolve relative database paths.

## 2026-09-15: Host Generation and Stale Project Directory Fix

- Main assigns each new window-scoped Host a unique databaseStartupId, used as the Host coordinator's startupId and also put into the initial and reload local ServicePort messages. It only identifies the process generation and does not replace the database ledger, workspaceIdentity or task owner.
- Each window has only one valid startup relay; binding a new Host revokes the old relay's control listener. After the old Host exits the mirror is changed to transport_closed and cannot replay ready; late state from an old generation does not update the current window. A failure mirror is still readable by the current window on refresh.
- The Renderer must get a ready and a service port with the same startupId before mounting the business Root; state-first and port-first are both fine, and a missing ID or cross-generation is not let through. A reload reuses the live Host's ID and does not re-run migration. The phone scoped attachment and remote replayable protocol are unchanged.

```text
Main assigns B → InitLocal(B) → Host state(B)
           └→ ServicePort(B)
Renderer：ready(B) + port(B) → Root
          ready(A) + port(B) → keep waiting
```

- The original Agent and global preparation share the async working-directory selection: when the project path does not exist, is ENOTDIR, lacks permission or is not a directory, the fallback directory is used only if the original fallback is available; cases where a custom command.cwd is not the default workspace fallback keep the original behavior.
- This only handles the execution cwd; database open, config read, disk full and database permission errors still fail, and cannot switch databases or create an empty-database fallback. After the new async preflight, cancel/destroy/generation are re-checked before the actual spawn.
- Regression: old Host exits/rebuilds after ready, late old-generation messages, both arrival orders, live Host reload, port missing ID; real ENOTDIR, regular file, EACCES injection, fallback directory unavailable and actual SQL errors still fail. E2E adds GLOBALDB-27/28, kept pending.

## 2026-09-15: Silent Startup When Nothing Is Pending (Todo 146)

This section supersedes the old rule "show copy in all preparation phases". See [Todo 146](../working-memory/provider-refactor/steps/todo-146-silent-database-startup.md) for details. A normal startup shows only the Logo; the initializing/upgrading, saving and finishing-startup text is shown only after a pending migration is confirmed. Failures always show. Maintenance no longer reports migrating; an empty check transaction does not show an upgrade result. The Host aggregates the migration kinds, actual executions and commit counts from the executor, and the Renderer and ARMS consume the same-source facts. The SQLite pre-check is used for display only, and the ledger is re-checked after taking the write lock; the original SQL/ID/checksum/transaction boundaries are unchanged. A session database that succeeded this time is reused by real path; failures and new attempts do not reuse it. Silent does not mean skipping maintenance or guaranteeing zero IO.

## 2026-09-15: Report the Last Applied ID Before Migration

- Goal: together with the current `app_version` and any existing failed `migration_id`, locate the migration starting point, without uploading the full ledger or checksums.
- After `BEGIN IMMEDIATE` succeeds and before any versioned migration SQL runs, the executor reads the last item from the small ledger by ID descending; frozen IDs are all ordered by zero-padded sequence number. A newly created ledger is empty and records `null`; if the lock was not obtained or the read did not succeed, the field is missing. Later commit/rollback must not overwrite this starting point.
- The optional `migration.lastAppliedMigrationId` is passed through the existing strict startup protocol. For this attempt the Host keeps a starting point for each recognized database, recorded separately for the tasks database and session database, kept on failure and cleared on retry; per-database starting points are not stuffed into cumulative migration stats.
- At the existing `database_startup_result` moment, additionally send one `database_startup_baseline` per database, value=1, with attributes `database_id` (existing internal identifier/hash), `database_kind` (tasks-index/session) and `last_applied_migration_id` (ID/none/unknown). The event ID includes the database identifier to distinguish different databases within the same attempt. Not repeated after the first report; early failures where no database was identified do not forge a starting-point event.
- An invalid ledger ID is not uploaded verbatim and is marked unknown; real read faults follow the original database exception path. UI, disk sampling, migration SQL/checksum/transaction, phone shared-host and continuous/replayable boundaries are all unchanged, there is no new interaction, and the existing GUI E2E needs no change.

```text
SQLite takes lock → read starting point → original migration/COMMIT or failure
                  ↓              ↓
            original state protocol → Host keeps per database → Main reports at preparation result
```

Acceptance: empty database none, old database exact starting point, reopen gives the latest ID; another writer committing first is read; execution failure keeps the pre-migration ID; unknown and no-record are distinguished; multiple databases not mixed up, duplicate snapshots not re-reported, manual retry clears; original SQL and checksum unchanged.

Verification record: app side 7 files 39 items, CLI original migration/async lock/crash recovery/session-store 4 files 60 items passed; root `pnpm typecheck`, `pnpm lint` (45 warnings / 0 errors), architecture (0 violations), CLI adapters/bootstrap tsc and adapters lint, desktop tsup passed. The built real tasks Worker verified in an isolated temp database: empty database starting point null; with only 0003 missing the starting point is 0002 with 1 item committed; opening again gives starting point 0003 with 0 items executed. No UI/E2E interaction was modified, no production ARMS event was sent; backend ingestion is still to be verified. Logs are at `/tmp/zcode-migration-baseline-*.log` on this machine.

## Memory Boundary for Large-Table Backup and Restore (2026-10-27)

The old implementation kept all rows of touchedTables in a JS array, then joined the sorted row JSON into one string. A multi-GB session database could exhaust heap first, and even with a larger heap could hit the V8 single-string length limit. Backup, checksum and restore must process row by row, so JS memory grows only with the largest single row, not with the table row count.

```text
Original database BEGIN IMMEDIATE → re-read ledger under lock → estimate space row by row
  → copy row by row to a standalone backup connection while computing row digests
  → sort digests in a temp SQLite file → compute table hash incrementally → commit backup, write completion metadata
  → original migration SQL → original database COMMIT
```

- The shared sqlite-migrations module remains the sole owner of backup and restore logic; the Host/CLI add no second executor. Historical SQL, checksum, single transaction and touchedTables scope are unchanged; backup is not skipped automatically by data size.
- New backup metadata version=2. Each row keeps the integer and BLOB type encoding and computes the SHA-256 of the row JSON; the fixed 32-byte digests are sorted in binary ascending order (duplicate rows kept), then SHA-256 is computed incrementally with the prefix `sqlite-table-v2\0`. Sorting is done by a temp SQLite file, with a limited page cache and on-disk temp storage; no whole-table data or whole-table string is collected.
- Restore accepts both version=1/2 and rejects unknown versions. The old version does disk sorting in the original JS UTF-16 string order, then incrementally reproduces the original outer JSON array hash, so existing backups stay usable. Old-version programs do not support reading new-version backups; ordinary downgrade still does not consume migration backups.
- During restore the backup database read transaction is held, tables are verified one by one and then rows written to the original database row by row; foreign keys off, cascade prevention, the original database single transaction, post-restore row count/hash/foreign key checks and failure rollback are kept. Untouched tables are unchanged.
- The original disk candidate directories, low-space handling and the latest-two-backups rule are kept. Database out-of-memory, corruption and verification failure are still reported as the real error, not disguised as low space.
- Acceptance uses standalone CLI regression: a restricted-heap child process handles data whose total body exceeds the V8 single-string limit, completing migration backup, close-and-reopen and restore; also verifies v1 Unicode/integer/BLOB compatibility, v2 row-order independence and duplicate rows, backup tamper rejection, and and migration-failure rollback. The GUI interaction and phone protocol are unchanged.
