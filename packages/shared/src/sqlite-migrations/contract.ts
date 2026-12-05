import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";

/** Historical SQL is checksum input and cannot be modified after publication; apply is only for migrations with data backfill. */
export interface SqliteMigration {
  id: string;
  /** When a development-branch migration is renumbered later, the old bookkeeping is kept; all existing aliases must have the same SQL checksum. */
  previousIds?: readonly string[];
  /** Checksums of the same migration's older published text. A ledger row matching one counts as applied and is never re-run: the text drifted (e.g. a shipped build with edited SQL), but the schema itself was already applied. Adding to this list is the ONLY allowed way to open a database whose recorded checksum no longer matches the current SQL text; editing historical SQL stays forbidden. */
  legacyChecksums?: readonly string[];
  appVersion: string;
  sql: string;
  touchedTables: readonly string[];
  apply?: (db: DatabaseSync) => void;
}

export interface MigrationBackupTable {
  name: string;
  columns: string[];
  rows: number;
  hash: string;
}

export interface MigrationBackup {
  /** v2 verifies incrementally by per-row digest; recovery still supports the v1 sorted JSON hash. */
  version: 1 | 2;
  database: string;
  journalTable?: "schema_migration" | "tasks_schema_migration";
  migrations: string[];
  tables: MigrationBackupTable[];
  skipped?: "insufficient-space";
}

export interface MigrationOptions {
  database: string;
  transactionOpen?: boolean;
  onBeforeApply?: (migrationId: string) => void | Promise<void>;
  onApplied?: (migrationId: string) => void;
  onCommitting?: () => void | Promise<void>;
  /** Keeps the three-column bookkeeping structure of the published Host task database; the CLI/project four-column structure is used by default. */
  journalTable?: "schema_migration" | "tasks_schema_migration";
  /** The writable volume directories in priority order; the first is usually ~/.spark/backup. */
  backupDirectories: readonly string[];
  /** Probed after the preferred volume fails; by default it enumerates volumes mounted by the platform, and tests can inject a controlled temporary directory. */
  fallbackBackupDirectories?: () => Promise<readonly string[]>;
  /** Compatible with the existing CLI schema_migration column names, while the app uses applied_at. */
  appliedAtColumn?: "time_applied" | "applied_at";
  now?: () => number;
  onBackupSkipped?: (backup: MigrationBackup) => void;
}

export interface MigrationResult {
  applied: string[];
  backupPath?: string;
  backupSkipped: boolean;
}

export class MigrationChecksumError extends Error {
  constructor(readonly migrationId: string) {
    super(`Migration checksum mismatch: ${migrationId}`);
    this.name = "MigrationChecksumError";
  }
}

export interface SqliteMigrationsContract {
  /** Serial admission, checksum verification, table-level backup, single-transaction migration; on failure it rolls back and throws. */
  migrate(
    db: DatabaseSync,
    migrations: readonly SqliteMigration[],
    options: MigrationOptions,
  ): Promise<MigrationResult>;
  /** Engineering recovery: call after stopping business writers; turns off foreign keys to prevent cascades, verifies table by table, and rolls back on failure. */
  restore(db: DatabaseSync, backupPath: string): Promise<void>;
}

/** A one-time CLI command before creating the window; it does not enter the session/message protocol. */
export const STORAGE_MIGRATION_COMMAND = "storage-migrate";
export const storageMigrationReportSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("storage-migrated"),
    applied: z.array(z.string()),
    backupPath: z.string().optional(),
    backupSkipped: z.boolean(),
  })
  .strict();
