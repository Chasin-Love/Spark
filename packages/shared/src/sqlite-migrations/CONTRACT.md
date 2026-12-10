# sqlite-migrations

SQLite upgrade infrastructure shared by CLI and Host; it understands no session, project, or business ownership.

- Called only by startup composition; business services cannot trigger recovery themselves. At call time the database is not in a transaction and the connection has busy_timeout set.
- BEGIN IMMEDIATE serializes migration admission first; the version is reread after taking the lock; backups land on disk over a separate connection while reads stay in the same snapshot, and a rollback on failure does not lose the backup.
- Historical checksums are computed only from SQL.trim(). A new apply must record the immutable version with its corresponding sql, declare all written tables, and make add-column steps re-entrant after table-level restore.
- Only touchedTables are backed up; the caller is responsible for complete declaration, mechanically verified by fixture hash tests. schema_migration is exclusively owned by the runner.
- Backup, validation, and restore process row by row; only one row of data enters JS at a time, and sorting uses a temp SQLite file with a bounded page cache. New backups version=2 hash by incrementing a SHA-256 digest over sorted rows, keeping duplicates; restore stays compatible with version=1's original sort/hash format. Format and large-table acceptance: [Startup spec](../../../../docs/desktop/database-migration-startup-gate-plan.md).
- Missing, empty, or illegal-table-name touchedTables is rejected before any SQL write. The Host may specify tasks_schema_migration, keeping its historical shape of time_applied with no app_version; backup metadata records the journal, and restore cleans only the matching ledger.
- previousIds is only for dev-branch migration moves: all existing IDs are validated against the same SQL checksum, and when the old ID is done its record is copied to the new ID without rerunning conversion or changing old records.
- Low disk space tries later volumes; when all are short it records skipped, which the caller must surface. Normal reads and normal degradation do not consume backups.
- Restore keeps the additive schema, with new columns taking defaults; the corresponding migration record is deleted after restore. Unknown migration IDs are kept.
- The only side-effect entries are migrate / restore; index.ts is the startup composition entry, contract.ts the stable port. SQLite uses Node's only available sync API; filesystem operations are all async.

Startup processes share the storage-migrate command name and the version=1 strict JSON completion schema; SQL is still executed only by the store-holding CLI's runner. The completion result carries applied / backupPath / backupSkipped; errors surface as non-zero exits, and completion frames are never forged.
