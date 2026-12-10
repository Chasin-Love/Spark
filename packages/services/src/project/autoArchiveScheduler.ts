import type { AutoArchiveInput, ProjectRepositoryContract } from "#src/project-storage/contract.js";
import type { ProjectTaskRef } from "#src/project/contract.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

/**
 * A scan does one settings read + one small index query, a negligible cost; 5 minutes lets a just-overdue or just-unprotected task
 * leave the list soon, without the "disappears the moment you open it" feel of hooking it onto clicks.
 */
export const TASK_AUTO_ARCHIVE_SCAN_INTERVAL_MS = 5 * 60 * 1000;

/** Settings keys that require an immediate catch-up scan after a change. */
const TASK_AUTO_ARCHIVE_SETTING_KEYS: ReadonlySet<string> = new Set([
  "taskAutoArchiveEnabled",
  "taskAutoArchiveOlderThanDays",
]);

export function shouldRescanTaskAutoArchive(keys: readonly string[]): boolean {
  return keys.some((key) => TASK_AUTO_ARCHIVE_SETTING_KEYS.has(key));
}

export interface TaskAutoArchiveSchedulerOptions {
  /** Read the current policy; returning null means auto-archive is off. */
  readPolicy(): Promise<AutoArchiveInput | null>;
  repository(): Promise<Pick<ProjectRepositoryContract, "archiveInactive">>;
  /** Called after at least one item is archived; responsible for broadcasting the project change and per-task archive events; not called when nothing changed. */
  afterChange(archived: ProjectTaskRef[]): Promise<void>;
  intervalMs?: number;
}

export interface TaskAutoArchiveScheduler {
  /** Scan once immediately and repeat at a fixed interval; repeated calls are no-ops. */
  start(): void;
  /** Serial scans; calls made while a scan is running merge into one catch-up scan. Returns the tasks archived this round. */
  scan(): Promise<ProjectTaskRef[]>;
  dispose(): void;
}

/**
 * The sole trigger of auto-archive.
 *
 * Bug root cause (2026-09-14): archiveInactive used to hang on the project service's readTree, and the sidebar re-runs readTree
 * on every taskListVersion change. Opening an old unread task -> CAS clears unread -> list refresh ->
 * readTree incidentally archived the task that had just become "no unread" -> the project tree false->true cleared the details, and the user perceived
 * it as "clicked but cannot open". The archive decision must not be triggered by any UI read or click, so it is wrapped up into Host scheduled scans:
 * first round at startup + fixed interval + catch-up scan after auto-archive settings change.
 */
export function createTaskAutoArchiveScheduler(
  options: TaskAutoArchiveSchedulerOptions,
): TaskAutoArchiveScheduler {
  const log = createServiceLogger("task-auto-archive");
  const intervalMs = options.intervalMs ?? TASK_AUTO_ARCHIVE_SCAN_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let running: Promise<ProjectTaskRef[]> | null = null;
  let queued: Promise<ProjectTaskRef[]> | null = null;

  const runOnce = async (): Promise<ProjectTaskRef[]> => {
    const policy = await options.readPolicy();
    if (!policy || disposed) return [];
    const archived = (await options.repository()).archiveInactive(policy);
    if (archived.length === 0) return archived;
    log.info(undefined, `Auto-archived ${archived.length} tasks`, {
      cutoff: policy.cutoff,
      taskIds: archived.map((task) => task.taskId),
    });
    await options.afterChange(archived);
    return archived;
  };

  const scan = (): Promise<ProjectTaskRef[]> => {
    if (disposed) return Promise.resolve([]);
    if (!running) {
      running = runOnce().finally(() => {
        running = null;
      });
      return running;
    }
    // A settings change and the timer can collide in the same round: the in-flight scan read the old policy, and one more scan must run after it ends;
    // multiple waiters share the same catch-up scan, avoiding queued duplicate write transactions.
    queued ??= running
      .catch(() => [])
      .then(() => {
        queued = null;
        return scan();
      });
    return queued;
  };

  const scanInBackground = () => {
    void scan().catch((error) => {
      log.warn(undefined, "The auto-archive scan failed, waiting for the next round", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  return {
    start() {
      if (timer || disposed) return;
      scanInBackground();
      timer = setInterval(scanInBackground, intervalMs);
      timer.unref?.();
    },
    scan,
    dispose() {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
