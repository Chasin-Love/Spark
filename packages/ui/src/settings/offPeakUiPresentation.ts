import type { SparkOffPeakTask } from "@spark/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";
import type { OffPeakTakeNumberAvailabilityStatus } from "@/store/offPeakTaskStore.js";

export type OffPeakCreateBlockReason = "plan" | "quota" | "unavailable";

/** The reason an idle-time creation is disabled is a long hint, and cannot keep the single-line layout of the generic short Tooltip. */
export const OFF_PEAK_CREATE_TOOLTIP_CLASSNAME =
  "max-w-[220px] [&>span]:break-words [&>span]:whitespace-normal [&>span]:text-wrap-pretty";

/** Creation is allowed only when the server successfully confirms a ticket can be taken; all other eligibility and dependency states fail closed. */
export function resolveOffPeakCreateBlockReason({
  availabilityStatus,
  canTakeNumber,
  grayEnabled,
  noPlan,
}: {
  availabilityStatus: OffPeakTakeNumberAvailabilityStatus;
  canTakeNumber: boolean | undefined;
  grayEnabled: boolean;
  noPlan: boolean;
}): OffPeakCreateBlockReason | null {
  if (!grayEnabled) return null;
  if (availabilityStatus === "loading" || availabilityStatus === "error") {
    return "unavailable";
  }
  if (noPlan) return "plan";
  if (availabilityStatus !== "ready") return "unavailable";
  return canTakeNumber === true ? null : "quota";
}

/** Convert the server's absolute recovery point into a localized remaining duration containing only hours/minutes. */
export function formatOffPeakRemainingWait(
  nextTakeAt: number,
  now: number,
  intl: IntlInstance,
): string {
  const remainingMs = nextTakeAt - now;
  if (remainingMs <= 0) {
    return intl.formatMessage({
      id: "offPeak.create.remaining.lessThanMinute",
    });
  }

  // The old Tooltip showed the year, month and day directly, with text too long and the user having to convert the waiting time on their own.
  // Round minutes up, to avoid showing 0 minutes or underestimating the server recovery point while a wait of dozens of seconds is still needed.
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) {
    return intl.formatMessage(
      { id: "offPeak.create.remaining.hoursMinutes" },
      { hours, minutes },
    );
  }
  if (hours > 0) {
    return intl.formatMessage(
      { id: "offPeak.create.remaining.hours" },
      { hours },
    );
  }
  return intl.formatMessage(
    { id: "offPeak.create.remaining.minutes" },
    { minutes },
  );
}

export type OffPeakStatusIconKind =
  | "moon"
  | "pause"
  | "spinner"
  | "success"
  | "warning"
  | "stopped";

export interface OffPeakStatusFooterPresentation {
  icon: OffPeakStatusIconKind;
  className: string;
  labelId: string;
  labelValues?: Record<string, string>;
}

/**
 * Sync only the create-state title that still holds the automatic default.
 * After a locale switch it must not overwrite user input, a template draft or a saved task title.
 */
export function resolveLocalizedOffPeakCreateTitle({
  currentTitle,
  hasInitialTitle,
  isEditing,
  nextDefaultTitle,
  previousDefaultTitle,
  titleTouched,
}: {
  currentTitle: string;
  hasInitialTitle: boolean;
  isEditing: boolean;
  nextDefaultTitle: string;
  previousDefaultTitle: string;
  titleTouched: boolean;
}): string {
  if (
    isEditing ||
    hasInitialTitle ||
    titleTouched ||
    currentTitle !== previousDefaultTitle
  ) {
    return currentTitle;
  }
  return nextDefaultTitle;
}

/** The sole mapping of idle-time card status icon and text, to avoid a paused one with a rank being wrongly drawn as the queued moon. */
export function resolveOffPeakStatusFooter(
  task: Pick<SparkOffPeakTask, "queuePosition" | "status">,
): OffPeakStatusFooterPresentation {
  switch (task.status) {
    case "queued":
      return task.queuePosition
        ? {
            icon: "moon",
            className: "text-idle-task",
            labelId: "offPeak.badge.queuePosition",
            labelValues: { position: String(task.queuePosition) },
          }
        : {
            icon: "moon",
            className: "text-idle-task",
            labelId: "offPeak.status.queued",
          };
    case "paused":
      return task.queuePosition
        ? {
            icon: "pause",
            // Paused and Queued are both queue states that still need attention, and the design uses the same brand low-emphasis pill.
            className: "text-idle-task",
            labelId: "offPeak.badge.pausedPosition",
            labelValues: { position: String(task.queuePosition) },
          }
        : {
            icon: "pause",
            className: "text-idle-task",
            labelId: "offPeak.status.paused",
          };
    case "running":
      return {
        icon: "spinner",
        className: "text-success",
        labelId: "offPeak.status.running",
      };
    case "completed":
      return {
        icon: "success",
        // Completed is a static terminal state that needs no further attention, and a success highlight would make it more eye-catching than active tasks.
        className: "text-foreground-subtle",
        labelId: "offPeak.status.completed",
      };
    case "failed":
      return {
        icon: "warning",
        className: "text-destructive",
        labelId: "offPeak.status.failed",
      };
    case "cancelled":
      return {
        icon: "stopped",
        className: "text-foreground-subtle",
        labelId: "offPeak.status.cancelled",
      };
  }
}

/** A terminal-state task will not be scheduled again, and a historically invalid selection must not be shown as a current error to fix. */
export function shouldShowOffPeakModelSelectionIssue(
  status: Pick<SparkOffPeakTask, "status">["status"],
): boolean {
  return status === "queued" || status === "paused" || status === "running";
}

/**
 * When a failed task still keeps the queue rank returned by the server, render the rank separately in a weakened style.
 * The main status mapping can return only one footer; a failed state needs to additionally keep the queue context, so it is not covered by Failure.
 */
export function resolveFailedOffPeakQueueFooter(
  task: Pick<SparkOffPeakTask, "queuePosition" | "status">,
): OffPeakStatusFooterPresentation | null {
  if (task.status !== "failed" || task.queuePosition === undefined) return null;
  return {
    icon: "moon",
    className: "text-idle-task",
    labelId: "offPeak.badge.queuePosition",
    labelValues: { position: String(task.queuePosition) },
  };
}
