// The authoritative version number of tasks-index rows/membership.
// sessions-index carries only list liveness and detail; task create/delete and organizational state such as pin/archive/unread
// are persisted in tasks-index.sqlite, and derived lists cannot sense forward row or ownership changes from session changes.
// After a mutation is committed, bump the version number here, so all task-row left table + session detail joins re-read and re-filter.
import { useSyncExternalStore } from "react";

let version = 0;
const listeners = new Set<() => void>();

/** Called after a task row or membership mutation: notify all sessions-index derived lists to re-pull the left table. */
export function bumpTaskListMembershipVersion(): void {
  version += 1;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function subscribeTaskListMembershipVersion(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTaskListMembershipVersion(): number {
  return version;
}

// The same workspace_task_list_changed arrives through several subscription chains (the shared subscription fan-out of
// useGlobalTaskList + the independent subscription of useWorkspaceTaskLists, with different object references after cross-RPC deserialization),
// each bumping once, so one ownership mutation would trigger several rounds of global membership re-pulls. Here by event content key,
// dedupe within a short window: the key includes the time fields of meta (updatedAt/unreadAt), ensuring only "repeated delivery of
// the same event" is merged; rapid consecutive real mutations (pin -> unpin and so on) differ in reason/timestamp and will not be swallowed by mistake.
// Events without meta (bulk archive / group operations) cannot build a reliable key, and are let through directly without dedup.
const BUMP_DEDUPE_WINDOW_MS = 500;
const BUMP_DEDUPE_MAX_KEYS = 256;
const recentBumpAtByKey = new Map<string, number>();

interface MembershipBumpEventLike {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId?: string;
  reason: string;
  taskMeta?: {
    updatedAt: number;
    unreadAt?: number;
  };
}

export function bumpTaskListMembershipVersionForWorkspaceEvent(
  event: MembershipBumpEventLike,
): void {
  if (!event.taskMeta || !event.taskId) {
    bumpTaskListMembershipVersion();
    return;
  }
  const workspaceKey = event.workspaceIdentity?.trim() || event.workspacePath;
  const dedupeKey = [
    workspaceKey,
    event.taskId,
    event.reason,
    event.taskMeta.updatedAt,
    event.taskMeta.unreadAt ?? "",
  ].join("::");
  const now = Date.now();
  const lastBumpAt = recentBumpAtByKey.get(dedupeKey);
  if (lastBumpAt !== undefined && now - lastBumpAt < BUMP_DEDUPE_WINDOW_MS) {
    return;
  }
  for (const [key, bumpedAt] of recentBumpAtByKey) {
    if (now - bumpedAt >= BUMP_DEDUPE_WINDOW_MS) {
      recentBumpAtByKey.delete(key);
    }
  }
  if (recentBumpAtByKey.size < BUMP_DEDUPE_MAX_KEYS) {
    recentBumpAtByKey.set(dedupeKey, now);
  }
  bumpTaskListMembershipVersion();
}

/** React binding: a version number change triggers a re-render (subscribe/get are module-level functions with stable references). */
export function useTaskListMembershipVersion(): number {
  return useSyncExternalStore(
    subscribeTaskListMembershipVersion,
    getTaskListMembershipVersion,
  );
}
