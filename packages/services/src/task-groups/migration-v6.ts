// Frozen append-only SQL of 0006; later structure changes must append a migration, and must not follow the running Repo in changing the checksum.
export const TASK_GROUP_ADMISSIONS_SQL = `
CREATE TABLE IF NOT EXISTS task_group_admissions (
  workspace_key TEXT NOT NULL,
  task_id TEXT NOT NULL,
  system_kind TEXT,
  user_organized INTEGER NOT NULL DEFAULT 0,
  creation_id TEXT,
  PRIMARY KEY (workspace_key, task_id)
);`;
