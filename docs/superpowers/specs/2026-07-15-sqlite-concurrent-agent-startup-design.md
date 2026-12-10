# SQLite multi-Agent concurrent startup design

## Background

Spark starts independent Agent processes for both local and remote workspaces; Agents under the same system user
share `~/.spark/cli/db/db.sqlite`. Window-level SSH host pooling lets multiple workspaces on the same SSH host
start Agents in parallel once the host is ready, so database initialization must support multiple processes entering at once.

On 2026-07-15 on `mac-studio`, when two remote workspaces started simultaneously: both Agents entered SQLite
migration, and one threw `database is locked` in the migration prelude and exited. The App
then only saw `Forge agent transport closed`, appearing as the other workspace in the same group not reconnecting.

The existing `migration-runner` runs `pragma journal_mode = wal` first and only later sets
`pragma busy_timeout = 5000`; meanwhile the `schema_migration` table creation also sits outside the migration
transaction. So the first initialization operation that needs a database lock has no waiting or serialization protection.

## Behavior contract

1. Local and remote Agents must use the same session-store startup entry and concurrency semantics, with no
   workspace-type branches added.
2. When multiple Agents open the same session DB at once, SQLite is the sole authority on initialization order; the UI, Host
   and SSH reconnect layers are not responsible for serializing database migration.
3. A database connection must carry a bounded busy timeout from the moment it opens, not set only after the first locking operation.
4. WAL journal mode initialization retries only a bounded number of times on `SQLITE_BUSY` from external writer contention; `SQLITE_LOCKED` errors immediately, avoiding an empty wait on a same-connection conflict. When it is already
   WAL, the journal mode write must not be repeated.
5. `schema_migration` table creation, checksum verification, unapplied migrations, and migration-record writes must
   sit in the same `BEGIN IMMEDIATE` transaction. A second process that acquires the write lock must re-check
   the migration state and must not rerun migrations that were already committed.
6. Exceeding the lock-wait deadline must close the database and return a structured `lock_timeout`; non-lock errors such as checksum mismatch, SQL
   errors, or open failures must not be retried or degraded.
7. After migration finishes, the existing SessionStorePort, database path, session data model, and read/write APIs
   stay unchanged. Local-workspace startup, history read/write, and session restore keep their features and call order.
8. The `:memory:` store keeps SQLite's native `memory` journal mode; it is not shared across processes, is not forced to
   WAL, and existing local tests and injection paths stay usable.

## Startup timing

```text
Agent A                                  Agent B
   |                                        |
   +-- open DB (busy timeout active)        +-- open DB (busy timeout active)
   +-- ensure WAL --------------------------+-- ensure WAL / observe WAL
   +-- BEGIN IMMEDIATE (lock owner)          +-- BEGIN IMMEDIATE (wait)
   +-- create migration table               |
   +-- verify/apply migrations              |
   +-- COMMIT ------------------------------+-- acquire lock
                                            +-- verify migrations (no-op)
                                            +-- COMMIT
   +-- startup continues                    +-- startup continues
```

## Non-goals

- Do not change workspaces on the same SSH host to serial reconnect.
- Do not split the session DB per workspace.
- Do not hold the migration lock in the UI, desktop main, Host, or relay.
- Do not retry all Agent startup failures indiscriminately.

## Regression verification

1. Two real Agent processes open the same brand-new DB simultaneously; both complete migration,
   and the final migration id is unique and complete.
2. While one Agent holds the migration lock, the other waits and succeeds after the first commits, instead of immediately throwing
   `database is locked`; the concurrent-process test needs repeated runs to widen the race window.
3. When the lock is held past the deadline, return `SqliteSessionMigrationError(kind=lock_timeout)`.
4. A checksum mismatch still returns `checksum_mismatch` immediately and is not swallowed by lock retries.
5. All existing session-store unit tests pass, proving the create, read/write, and restore paths shared by local workspaces have no
   behavior regression.
6. The `:memory:` store completes all migrations, verifying the existing injection style of local bootstrap is unchanged.

## 2026-09-14 large-database startup supplement

CLI/TUI and Protocol startup moved to async entries; external lock waiting for WAL and BEGIN shares a 60-minute budget, with a single native busy of 25ms and async backoff of 10-200ms. The sync constructor keeps the original 5-second compatibility entry; the business connection 5-second policy is also restored after async migration ends. Long SQLite SQL itself still runs synchronously, but each stage's control frame flushes first, so Host/UI can keep showing status thanks to process isolation.

Migration and the ledger all remain in the same IMMEDIATE transaction, and ready is sent only after COMMIT succeeds. Historical SQL/IDs/checksums are unchanged, and the whitelist-equivalent executor is only for entries not yet on the ledger. The full design, error, and verification boundaries are in `docs/desktop/database-migration-startup-gate-plan.md` and Todo 144; Host tasks-index initialization is not part of this loading.
