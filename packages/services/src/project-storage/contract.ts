import type {
  ProjectRepositoryContract,
  ProjectTaskRef,
} from "#src/project-storage/repository-contract.js";
export * from "#src/project-storage/repository-contract.js";
import type { DatabaseSync } from "node:sqlite";
import type { AppSettings } from "@spark/shared";
import type { MigrationResult } from "@spark/shared/sqlite-migrations";

export interface ProjectMigrationContext {
  /** Trusted holder of the Server identity; not affected by client requests or the old canonical route. */
  hostId?: string;
  backupDirectories: readonly string[];
  settings?: Pick<
    AppSettings,
    "lastWorkspaceSession" | "recentProjects" | "sourceServers" | "connectionProfiles"
  >;
  now?: () => number;
  warn?: (message: string, details?: Record<string, unknown>) => void;
}

/** Versioned migration port for the Host database; never reads or modifies the CLI db.sqlite. */
export interface ProjectStorageContract {
  /** After an additive upgrade, hand over newly added rows/deletions/title intents from the old version in the same transaction; called on every startup, never recomputes processed NULLs. */
  migrate(db: DatabaseSync, context: ProjectMigrationContext): Promise<MigrationResult>;
  repository(db: DatabaseSync, hostId?: string): ProjectRepositoryContract;
  admitTaskIdentity(
    db: DatabaseSync,
    task: ProjectTaskRef & { forkedFromTaskId?: string },
    hostId?: string,
  ): void;
}
