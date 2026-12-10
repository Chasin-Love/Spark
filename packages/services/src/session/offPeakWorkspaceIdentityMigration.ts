import { OFF_PEAK_TERMINAL_STATUSES } from "@spark/shared";
import type { DatabaseSync } from "node:sqlite";

const terminalStatuses = OFF_PEAK_TERMINAL_STATUSES.map((status) => `'${status}'`).join(", ");

/** Executed inside the caller's identity-migration write transaction, immediately followed by the caller's unified rekey. */
export function cancelConflictingOffPeakBindings(
  db: DatabaseSync,
  sourceKey: string,
  targetKey: string,
  now: number,
): void {
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(off_peak_tasks)")
      .all()
      .map((row) => row.name),
  );
  if (!["workspace_key", "session_id", "status"].every((column) => columns.has(column))) return;

  // Bug cause: active bindings legal under their own two keys collide on a partial unique index at rekey, rolling back the whole
  // workspace migration. Keep the target binding first, fully cancel the source conflicting rows, then migrate all history in the same write transaction.
  // Reuse markTerminal's cancel fields; the ticket and settled_at keep their original values, wrapped up by the existing settle outbox.
  db.prepare(`UPDATE off_peak_tasks
    SET status = 'cancelled', ended_at = ?, updated_at = ?, failure_reason = NULL,
        schedulable = 0, claim_running = 0, claimed_at = NULL
    WHERE workspace_key = ? AND session_id IS NOT NULL
      AND status NOT IN (${terminalStatuses})
      AND EXISTS (
        SELECT 1 FROM off_peak_tasks target
        WHERE target.workspace_key = ? AND target.session_id = off_peak_tasks.session_id
          AND target.status NOT IN (${terminalStatuses})
      )`).run(now, now, sourceKey, targetKey);
}
