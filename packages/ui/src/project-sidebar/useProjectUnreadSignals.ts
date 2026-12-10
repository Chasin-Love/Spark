import { useEffect, useRef } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import type {
  ProjectTaskRef,
  WebRemoteControlStatus,
  WindowHostTaskUnreadSignal,
} from "@/project-sidebar/contract.js";
import { mutateProjectTask, readProjectTaskMeta } from "@/project-sidebar/task-mutation.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { onTaskNavigationCommitted } from "@/store/sparkSessionStoreNavigation.js";
import { logger } from "@/logger.js";

/** Foreground-completion backfill record: written = already backfilled, marker = the unread version of the backfill reply (the CAS credential for auto-clearing). */
interface ForegroundCompletionEntry {
  target: WindowHostTaskUnreadSignal["address"];
  written: boolean;
  marker?: number;
}
type ForegroundCompletionMap = Map<string, ForegroundCompletionEntry>;

/** The directory Provider is the sole consumer; it saves only the receive watermark and in-flight commands, and keeps no second copy of the unread state. */
export function useProjectUnreadSignals(
  scopes: Array<{ workspacePath: string; workspaceIdentity?: string }>,
  refresh: () => Promise<void>,
  observeRemoteViewing = false,
) {
  const services = useBaseWorkspaceServices();
  const availablePlatform = useOptionalPlatform();
  const platform = observeRemoteViewing ? availablePlatform : null;
  const tabs = useTabStoreApi();
  const scopeKey = JSON.stringify(scopes);
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;
  const received = useRef(new Map<string, { updatedAt: number; status: string }>());
  // useRef rather than a Map inside the effect: a change in dependencies such as scopeKey would rerun the effect,
  // and records not yet backfilled/cleared must not be lost along with the closure.
  const foregroundCompletionsRef = useRef<ForegroundCompletionMap>(new Map());
  // The serial queue and in-flight marks of the same task must survive across effects: after an effect rerun (scopeKey/services
  // change), the old instance's unfinished mark-unread and the new instance's retry/clear still share one chain,
  // otherwise a late old backfill would land in the store after the auto-clear, recreating an unread that cannot be auto-cleared.
  const foregroundQueuesRef = useRef(new Map<string, Promise<void>>());
  // An in-flight backfill is stored as a Promise per task: when focus arrives before the backfill reply, flushThenClear must
  // wait for the in-flight Promise to settle before doing the marker CAS clear, otherwise the clear cannot read the marker and fails.
  const foregroundPendingWritesRef = useRef(new Map<string, Promise<void>>());
  const foregroundPendingClearsRef = useRef(new Set<string>());
  const taskKey = (target: ProjectTaskRef) =>
    JSON.stringify([target.workspaceIdentity?.trim() || target.workspacePath, target.taskId]);
  // The queue hangs on a component-level ref: serial across effects; the command itself verifies whether the current record is still valid.
  const enqueueForegroundCommand = (
    target: ProjectTaskRef,
    command: () => Promise<void>,
  ) => {
    const key = taskKey(target);
    const previous = foregroundQueuesRef.current.get(key) ?? Promise.resolve();
    const current = previous.then(command);
    const settled = current
      .catch(() => {})
      .finally(() => {
        if (foregroundQueuesRef.current.get(key) === settled) {
          foregroundQueuesRef.current.delete(key);
        }
      });
    foregroundQueuesRef.current.set(key, settled);
    return current;
  };
  useEffect(() => {
    let disposed = false;
    const pending = new Set<{
      target: WindowHostTaskUnreadSignal["address"];
      viewed: boolean;
      started: boolean;
    }>();
    const ports = {
      service: services.sparkTaskService,
      controller: services.windowControllerService,
    };
    const foregroundCompletions = foregroundCompletionsRef.current;
    // Plan A: a foreground completion does not write unread immediately, it only records; on leaving the window (blur/minimize/page hidden) it backfills
    // the unread so the badge/blue dot lights up, and when the user returns to the window with the task still in front, it auto-clears by the exact written-back marker
    // - "a blue dot stuck on the task being opened, which must be clicked away and back" is not allowed. Never backfill while focused.
    // spec: docs/ui/task-unread-state.md passive unread marking, "leave-time backfill of foreground completion".
    // The serial queue and in-flight marks of backfill/clear hang on a component-level ref (shared across effects): after an effect rerun
    // the old instance's unfinished command is continued by the new instance per the shared record, and is neither silently skipped nor written twice.
    const flushOnLeave = () => {
      const writes: Array<Promise<void>> = [];
      for (const [key, entry] of foregroundCompletions) {
        if (entry.written) continue;
        // An in-flight backfill already exists: wait for it to finish (rather than skip it). Skipping would make the immediately following
        // auto-clear unable to read the marker, and the unread would be stuck permanently on the task being opened.
        const pendingWrite = foregroundPendingWritesRef.current.get(key);
        if (pendingWrite) {
          writes.push(pendingWrite);
          continue;
        }
        const command = enqueueForegroundCommand(entry.target, async () => {
          // When the record has been overwritten/cleared by a new signal, a late reply no longer drives state.
          if (foregroundCompletionsRef.current.get(key) !== entry) return;
          const meta = await mutateProjectTask(
            ports,
            entry.target,
            { kind: "mark-unread" },
            entry.target.remoteSessionId,
          );
          // Set written only when the write succeeds; on failure keep false and retry at the next lifecycle event, so the reminder is not lost.
          entry.written = true;
          if (meta?.unreadAt != null) entry.marker = meta.unreadAt;
        })
          .then(async () => {
            foregroundPendingWritesRef.current.delete(key);
            if (!disposed) await latestRefresh.current();
          })
          .catch((error: unknown) => {
            foregroundPendingWritesRef.current.delete(key);
            if (!disposed) {
              logger.warn("[project-sidebar] Failed to write the unread state back after a foreground completion", {
                ...entry.target,
                error,
              });
              void latestRefresh.current();
            }
          });
        foregroundPendingWritesRef.current.set(key, command);
        writes.push(command);
      }
      return Promise.all(writes);
    };
    const clearOnFocus = () => {
      for (const [key, entry] of [...foregroundCompletions]) {
        // Clear only records that "were backfilled and where the task was still in front when the user returned to the window";
        // those not backfilled (never left) keep the record, waiting for a real leave event.
        if (!entry.written || entry.marker == null) continue;
        // focus and visibilitychange-visible may fire back to back: dedupe the in-flight clear, to avoid a duplicate mark-read.
        if (foregroundPendingClearsRef.current.has(key)) continue;
        if (!(isDesktopViewing(entry.target) || isRemoteViewing(entry.target))) continue;
        foregroundPendingClearsRef.current.add(key);
        // mark-read runs in the same task queue after the backfill: by then the backfill reply has arrived and the marker is in place.
        // A marker that is still empty means the backfill failed (keep the record and retry on the next leave); the record is removed only when the CAS succeeds.
        // An effect rerun does not interrupt this command; a late reply goes by "the record is still there", and is not silently dropped before the clear.
        void enqueueForegroundCommand(entry.target, async () => {
          if (entry.marker == null) return;
          await mutateProjectTask(
            ports,
            entry.target,
            { kind: "mark-read", expectedUnreadAt: entry.marker },
            entry.target.remoteSessionId,
          );
          if (foregroundCompletionsRef.current.get(key) === entry) {
            foregroundCompletionsRef.current.delete(key);
          }
        })
          .then(async () => {
            foregroundPendingClearsRef.current.delete(key);
            if (!disposed) await latestRefresh.current();
          })
          .catch((error: unknown) => {
            foregroundPendingClearsRef.current.delete(key);
            if (!disposed) {
              logger.warn("[project-sidebar] Failed to auto-mark as read after a foreground completion", { ...entry.target, error });
              void latestRefresh.current();
            }
          });
      }
    };
    let remoteView: WebRemoteControlStatus["mobileTaskView"];
    let statusEventSeen = false;
    let statusReady = !platform;
    let releaseStatus!: () => void;
    const initialStatus = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    if (statusReady) releaseStatus();
    const isRemoteViewing = (target: WindowHostTaskUnreadSignal["address"]) =>
      remoteView?.taskId === target.taskId &&
      (remoteView.workspaceIdentity?.trim() || remoteView.workspacePath) ===
        (target.workspaceIdentity?.trim() || target.workspacePath) &&
      (!remoteView.remoteSessionId ||
        !target.remoteSessionId ||
        remoteView.remoteSessionId === target.remoteSessionId);
    const acceptStatus = (status: WebRemoteControlStatus) => {
      if (disposed) return;
      // Consume only the transient viewing fact verified by Main; neither the last navigation position nor the connection-state grace can stand in for it.
      const previousViewKey = remoteView
        ? JSON.stringify([taskKey(remoteView), remoteView.remoteSessionId])
        : null;
      remoteView = status.mobileTaskView;
      statusReady = true;
      releaseStatus();
      let pendingWrite = false;
      for (const operation of pending)
        if (isRemoteViewing(operation.target)) {
          operation.viewed = true;
          pendingWrite ||= operation.started;
        }
      if (
        !remoteView ||
        previousViewKey === JSON.stringify([taskKey(remoteView), remoteView.remoteSessionId]) ||
        pendingWrite
      )
        return;
      const target = remoteView;
      // When a write is already in flight, reuse its exact reply CAS; a new view after the write ended reads the authoritative marker.
      // Later completion commands queue after this read and CAS, and must not read a new marker produced after leaving.
      void enqueueForegroundCommand(target, async () => {
        const meta = await readProjectTaskMeta(ports, target, target.remoteSessionId);
        if (disposed || meta?.unreadAt == null) return;
        await mutateProjectTask(
          ports,
          target,
          { kind: "mark-read", expectedUnreadAt: meta.unreadAt },
          target.remoteSessionId,
        );
      })
        .then(() => {
          if (!disposed) return latestRefresh.current();
        })
        .catch((error) => {
          if (!disposed) {
            logger.warn("[project-sidebar] Failed to write the read state when viewing the task", { ...target, error });
            void latestRefresh.current();
          }
        });
    };
    // Must be handled event by event; React state batching would lose the fact of "left right after viewing".
    const unsubscribeStatus = platform?.onWebRemoteControlStatusChanged?.((status) => {
      statusEventSeen = true;
      acceptStatus(status);
    });
    if (platform)
      void platform
        .getWebRemoteControlStatus()
        .then((status) => {
          if (!statusEventSeen) acceptStatus(status);
        })
        .catch((error) => {
          if (disposed || statusEventSeen) return;
          // When the state is unreadable, do not guess "already seen", and do not make the local completion write wait forever; a new valid view still converges through the exact CAS.
          statusReady = true;
          releaseStatus();
          logger.warn("[project-sidebar] The initial read of the view state failed", error);
        });
    const isDesktopViewing = (target: ProjectTaskRef) => {
      const tabState = tabs.getState();
      const tab = tabState.tabs.find((item) => item.id === tabState.activeTabId);
      const key = target.workspaceIdentity?.trim() || target.workspacePath;
      const state = useSparkSessionStore.getState();
      const route = state.taskNavHistory.entries[state.taskNavHistory.cursor];
      // A foreground completion recognizes only the full navigation address; a cached activeTaskId or a same-named task in another workspace does not represent the current page.
      return Boolean(
        route?.kind === "task" &&
        route.taskId === target.taskId &&
        (route.workspaceIdentity?.trim() || route.workspacePath) === key &&
        tab &&
        isWorkspaceTab(tab) &&
        (tab.workspaceIdentity?.trim() || tab.workspacePath) === key &&
        state.getWorkspaceState(target.workspacePath, target.workspaceIdentity).activeTaskId ===
          target.taskId,
      );
    };
    // Activating the tab first across workspaces would expose a cached task, and a draft may also keep old history; consume only the full target of the committed selection.
    const onVisibilityChange = () => {
      // Minimize/occlusion = leave (backfill); becoming visible again = return (retry the backfill first, then auto-clear what is in front).
      if (document.hidden) flushOnLeave();
      else flushThenClear();
    };
    const flushThenClear = async () => {
      // Returning to the window/becoming visible: first wait for the backfill to settle (the reminder is made up after the source recovers),
      // then auto-clear the tasks that were backfilled and are still in front. The order guarantees the clear consumes only an already written marker.
      await flushOnLeave();
      clearOnFocus();
    };
    window.addEventListener("blur", flushOnLeave);
    window.addEventListener("focus", flushThenClear);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const navigation = onTaskNavigationCommitted((target) => {
      for (const operation of pending) {
        if (
          operation.target.taskId === target.taskId &&
          (operation.target.workspaceIdentity?.trim() || operation.target.workspacePath) ===
            (target.workspaceIdentity?.trim() || target.workspacePath) &&
          isDesktopViewing(target)
        )
          operation.viewed = true;
      }
    });
    const receive = (signal: WindowHostTaskUnreadSignal) => {
      if (disposed) return;
      const target = signal.address;
      const key = JSON.stringify([
        target.workspaceIdentity?.trim() || target.workspacePath,
        target.taskId,
      ]);
      const previous = received.current.get(key);
      if (
        previous &&
        (previous.updatedAt > signal.updatedAt ||
          (previous.updatedAt === signal.updatedAt && previous.status === signal.status))
      )
        return;
      received.current.set(key, signal);
      if (isDesktopViewing(target) || isRemoteViewing(target)) {
        // If the page is already hidden (minimized) when the signal arrives, no blur event will follow, so backfill directly.
        foregroundCompletions.set(taskKey(target), { target, written: false });
        if (document.hidden) flushOnLeave();
        return;
      }
      // A non-viewing path was going to write unread anyway, so also clear any leftover foreground-completion record, to avoid a duplicate backfill.
      foregroundCompletions.delete(taskKey(target));
      const operation = { target, viewed: false, started: false };
      pending.add(operation);
      let committed = false;
      void enqueueForegroundCommand(target, async () => {
        try {
          if (!statusReady) await initialStatus;
          if (disposed || operation.viewed || isDesktopViewing(target) || isRemoteViewing(target))
            return;
          operation.started = true;
          const meta = await mutateProjectTask(
            ports,
            target,
            { kind: "mark-unread" },
            target.remoteSessionId,
          );
          committed = true;
          if (disposed) return;
          if (operation.viewed && meta?.unreadAt != null)
            await mutateProjectTask(
              ports,
              target,
              { kind: "mark-read", expectedUnreadAt: meta.unreadAt },
              target.remoteSessionId,
            );
        } finally {
          // Remove at the end of the synchronous JS run, to prevent a new view command from being lost when reply handling has finished but pending still remains.
          pending.delete(operation);
        }
      })
        .then(async () => {
          if (!disposed) await latestRefresh.current();
        })
        .catch((error: unknown) => {
          if (disposed) return;
          if (!committed && received.current.get(key) === signal) received.current.delete(key);
          logger.warn("[project-sidebar] Failed to write the unread state after a background completion", { ...target, error });
          void latestRefresh.current();
        })
        .finally(() => pending.delete(operation));
    };
    const subscriptions = services.windowControllerService
      ? [services.windowControllerService.onDynamicTaskUnreadSignal()(receive)]
      : scopes.map((scope) =>
          services.sparkTaskService.onDynamicWorkspaceEvent(scope)((event) => {
            if (
              event.type !== "workspace_task_list_changed" ||
              event.reason !== "task_status_changed" ||
              event.unreadSignal !== "background_terminal" ||
              !event.taskMeta ||
              (event.taskMeta.status !== "completed" && event.taskMeta.status !== "error")
            )
              return;
            receive({
              address: {
                taskId: event.taskId ?? event.taskMeta.taskId,
                workspacePath: event.workspacePath,
                ...(event.workspaceIdentity ? { workspaceIdentity: event.workspaceIdentity } : {}),
              },
              updatedAt: event.taskMeta.updatedAt,
              status: event.taskMeta.status,
            });
          }),
        );
    return () => {
      disposed = true;
      subscriptions.forEach((subscription) => subscription.dispose());
      navigation.dispose();
      unsubscribeStatus?.();
      window.removeEventListener("blur", flushOnLeave);
      window.removeEventListener("focus", flushThenClear);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      releaseStatus();
    };
  }, [services, tabs, platform, services.windowControllerService ? "controller" : scopeKey]);
}
