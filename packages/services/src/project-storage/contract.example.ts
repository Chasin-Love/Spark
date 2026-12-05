/**
 * Standard project-storage call example: agents write code by imitation, and this is the reference to imitate.
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectStorageContract } from "#src/project-storage/contract.js";

export async function exampleProjectStorage(
  port: ProjectStorageContract,
  db: DatabaseSync,
  backupDirectory: string,
): Promise<void> {
  await port.migrate(db, { backupDirectories: [backupDirectory] });
}

export function exampleForkOwnership(port: ProjectStorageContract, db: DatabaseSync): void {
  port.repository(db).reserveCreatedTask({
    task: { workspacePath: "/project", taskId: "fork" },
    parentTaskId: "parent",
  });
}
