import { useEffect, useRef } from "react";
import type { IPlatformService } from "@spark/shared";
import type { SparkOffPeakTaskStatus } from "@spark/shared";
import type { IOffPeakTaskService } from "@spark/services";
import type { IntlInstance } from "@/i18n/index.js";
import { logger } from "@/logger.js";

// Off-peak task system notification (notification; authoritative path in-app, a notification click jumps to the session; style to be designed).
// Mounted globally (App root, one per window): the main process dispatchTaskNotification dedups by (status:taskId) within 3s,
// so repeated triggers from multiple windows show only one, and no leader election is needed. Polling is independent of the host sync (the renderer has no sqlite access).

const OFF_PEAK_NOTIFICATION_POLL_MS = 30_000;

/** Off-Peak aggregation notifies only terminal states; permission/elicitation is handled by the normal session notification chain, to avoid duplicate notifications. */
function notifiableStatus(status: SparkOffPeakTaskStatus): "completed" | "failed" | null {
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return null;
}

export function useOffPeakTaskNotifications(params: {
  offPeakTaskService: IOffPeakTaskService;
  platform: Pick<IPlatformService, "showTaskNotification"> | null | undefined;
  enabled: boolean;
  formatMessage: IntlInstance["formatMessage"];
}): void {
  const { offPeakTaskService, platform, enabled, formatMessage } = params;
  // offPeakTaskId → the status seen last time; triggers only on the edge of "new → a state that needs notification", to avoid resending every round.
  const seenStatusRef = useRef(new Map<string, SparkOffPeakTaskStatus>());

  useEffect(() => {
    if (!enabled || !platform) return;
    let disposed = false;

    const tick = async () => {
      try {
        const tasks = await offPeakTaskService.list();
        if (disposed) return;
        const seen = seenStatusRef.current;
        const alive = new Set<string>();
        for (const task of tasks) {
          alive.add(task.offPeakTaskId);
          const previous = seen.get(task.offPeakTaskId);
          seen.set(task.offPeakTaskId, task.status);
          if (previous === task.status) continue;
          const kind = notifiableStatus(task.status);
          if (!kind) continue;
          // A task seen for the first time already in a terminal state (such as existing ones when the app has just opened) gets no backfilled historical notification, and is notified only on a real transition.
          if (previous === undefined) continue;
          const titleKey =
            kind === "completed" ? "offPeak.notify.completed.title" : "offPeak.notify.failed.title";
          const bodyKey =
            kind === "completed" ? "offPeak.notify.completed.body" : "offPeak.notify.failed.body";
          try {
            platform.showTaskNotification({
              // A click jumps using the run session's taskId (a terminal state with no session cannot jump, and taskId falls back to offPeakTaskId).
              taskId: task.sessionId ?? task.conversationId ?? task.offPeakTaskId,
              status: kind === "completed" ? "completed" : "failed",
              title: formatMessage({ id: titleKey }),
              body: formatMessage({ id: bodyKey }, { title: task.title || task.prompt }),
            });
          } catch (error) {
            logger.warn("[off-peak] notification dispatch failed", error);
          }
        }
        // Clean up tasks that have disappeared (deleted), to keep the Map from growing without bound.
        for (const id of seen.keys()) {
          if (!alive.has(id)) seen.delete(id);
        }
      } catch (error) {
        logger.warn("[off-peak] notification poll failed", error);
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), OFF_PEAK_NOTIFICATION_POLL_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [enabled, platform, offPeakTaskService, formatMessage]);
}
