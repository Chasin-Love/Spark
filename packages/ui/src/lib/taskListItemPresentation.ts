import type { SparkTaskMeta } from "@spark/shared";
import type { TaskListRowActivity } from "@/v4/taskListRowActivity.js";

// The row root carries selection, drag and menu at once; in-row buttons, interactive capsules and workflow run rows have their own click semantics,
// and double-clicking those targets must not let the rename dialog bubble up from the row root.
const TASK_ROW_RENAME_BLOCKED_SELECTOR = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  '[contenteditable="true"]',
  "[data-task-row-actions]",
  "[data-task-interaction-badge]",
  "[data-workflow-run-line]",
].join(",");

export function isTaskRowRenameBlockedTarget(target: EventTarget | null): boolean {
  // A non-Element target (such as a text node) is not treated as a whole-row double-click, to avoid opening the dialog by mistake.
  if (!(target instanceof Element)) return true;
  return Boolean(target.closest(TASK_ROW_RENAME_BLOCKED_SELECTOR));
}

export function deriveTaskLeadingIndicator(
  task: SparkTaskMeta,
  activity: TaskListRowActivity | null,
): "error" | "unread" | "loading" | "none" {
  if (activity?.phase === "error") {
    return "error";
  }

  // When search results or sessions-index are not yet hydrated, there may be no activity sidecar.
  // In that case, fall back only to the persisted error; once there is a sessions-index, the phase is the live authority.
  if (!activity && task.status === "error") {
    return "error";
  }

  // unread is a tasks-index membership field, and the blue dot must read the current
  // query-cache row directly; it no longer falls back to the old Zustand map, so two unread authorities do not fight each other.
  if (typeof task.unreadAt === "number") {
    return "unread";
  }

  if (activity?.phase === "prewarming" || activity?.phase === "running") {
    return "loading";
  }

  // persisted status=running only says no terminal state had been received at the last write to disk; it does not mean the task is still running live after the app is freshly entered.
  // loading must be clearly proven by the current runtime, otherwise the history list would show a task left unfinished last time as spinning forever.
  return "none";
}

export function formatTaskRelativeTime(
  timestamp: number,
  intl: {
    formatMessage: (desc: { id: string }, values?: Record<string, string>) => string;
  },
): string {
  const diff = Date.now() - timestamp;
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return intl.formatMessage({ id: "taskList.justNow" });
  if (minutes < 60) {
    return intl.formatMessage({ id: "taskList.minutesAgo" }, { minutes: String(minutes) });
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return intl.formatMessage({ id: "taskList.hoursAgo" }, { hours: String(hours) });
  }

  const days = Math.floor(hours / 24);
  return intl.formatMessage({ id: "taskList.daysAgo" }, { days: String(days) });
}
