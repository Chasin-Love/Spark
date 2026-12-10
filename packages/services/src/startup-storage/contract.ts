import type { MigrationResult } from "@spark/shared/sqlite-migrations";

export interface AgentStorageMigrationInput {
  /** Reuses the result of the existing Agent executable resolver; the runtime arguments before the protocol command are kept as is. */
  command: {
    command: string;
    args?: readonly string[];
    cwd?: string;
    env?: Record<string, string>;
  };
  env?: NodeJS.ProcessEnv;
}
export interface StartupStorageContract {
  /** Waits for the same CLI migration to finish and closes the connection; a non-zero exit/illegal result is rejected, and the business runtime is not started. */
  migrateAgent(input: AgentStorageMigrationInput): Promise<MigrationResult>;
}
