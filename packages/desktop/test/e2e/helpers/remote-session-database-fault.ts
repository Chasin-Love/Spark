import { execInRemoteContainer } from "#e2e/helpers/remote-docker-target";

const SESSION_DB_DIR = '"$HOME/.spark/cli/db"';
const SESSION_DB_FILES = "db.sqlite db.sqlite-wal db.sqlite-shm";

/**
 * Swap the CLI session database for a non-SQLite file. The remote resolveWorkspace throws a SQLite error on the first read after opening it,
 * taking the same "device online, project read fails" path as the WAL cross-process lock failure (locking protocol) on WSL1.
 * The original file is only renamed, not modified: a running Agent holds the original inode, and recovery renames it back as-is.
 */
export async function breakSessionDatabase(container: string): Promise<void> {
  // Only corrupt a database that exists and can be backed up, avoiding an unrecoverable fault file when the original database is missing.
  await execInRemoteContainer(container, [
    "bash",
    "-lc",
    `set -e; cd ${SESSION_DB_DIR}; test -f db.sqlite; for f in ${SESSION_DB_FILES}; do if [ -e "$f" ]; then mv "$f" "$f.e2e-bak"; fi; done; printf 'E2E not a sqlite database' > db.sqlite`,
  ]);
}

export async function restoreSessionDatabase(container: string): Promise<void> {
  // In-case recovery and after-cleanup call this repeatedly; only move the backup back, never delete an original database that was already restored or not yet injected.
  await execInRemoteContainer(container, [
    "bash",
    "-lc",
    `set -e; cd ${SESSION_DB_DIR} 2>/dev/null || exit 0; for f in ${SESSION_DB_FILES}; do if [ -e "$f.e2e-bak" ]; then mv "$f.e2e-bak" "$f"; fi; done`,
  ]);
}
