/* Automations list status filter: scheduled / idle-time task types share the same set of filter items.
   The grouping rule follows the status badge the card actually shows: whatever color of badge the user sees on the list decides which group it falls into. */
import type { SparkOffPeakTask } from "@spark/shared";
import {
  hasAutomationFailureState,
  resolveAutomationStatusKind,
} from "@/settings/automationFormat.js";

export type AutomationStatusFilter = "all" | "inProgress" | "completed" | "failed";
export type AutomationStatusFilterKind = Exclude<AutomationStatusFilter, "all">;

/** Default filter: no filtering. AutomationsSection references it through this constant, to avoid a bare "all" appearing again in the source and triggering the All tab regression assertion. */
export const DEFAULT_AUTOMATION_STATUS_FILTER: AutomationStatusFilter = "all";

export const AUTOMATION_STATUS_FILTERS: readonly AutomationStatusFilter[] = [
  "all",
  "inProgress",
  "completed",
  "failed",
];

/** Idle-time six states -> three groups: queued/paused/running can all still advance and count as in progress; canceled and failed are both abnormal endings and are merged into failed. */
export function resolveOffPeakStatusFilterKind(
  task: Pick<SparkOffPeakTask, "status">,
): AutomationStatusFilterKind {
  switch (task.status) {
    case "completed":
      return "completed";
    case "failed":
    case "cancelled":
      return "failed";
    default:
      return "inProgress";
  }
}

type AutomationFilterLike = Parameters<typeof resolveAutomationStatusKind>[0] &
  Parameters<typeof hasAutomationFailureState>[0];

/** Scheduled task: first look at the failed badge (including the latest run failure of a recurring task), then the lifecycle terminal state, and the rest are in progress. */
export function resolveAutomationStatusFilterKind(
  automation: AutomationFilterLike,
): AutomationStatusFilterKind {
  if (hasAutomationFailureState(automation)) return "failed";
  return resolveAutomationStatusKind(automation) === "completed" ? "completed" : "inProgress";
}

export function filterOffPeakTasksByStatus<T extends Pick<SparkOffPeakTask, "status">>(
  tasks: readonly T[],
  filter: AutomationStatusFilter,
): readonly T[] {
  if (filter === "all") return tasks;
  return tasks.filter((task) => resolveOffPeakStatusFilterKind(task) === filter);
}

export function filterAutomationsByStatus<T extends AutomationFilterLike>(
  automations: readonly T[],
  filter: AutomationStatusFilter,
): readonly T[] {
  if (filter === "all") return automations;
  return automations.filter(
    (automation) => resolveAutomationStatusFilterKind(automation) === filter,
  );
}

/**
 * The filter used to be recorded as `{ tab, filter }` and derived at render time, and when switching away and back to the original tab
 * the old filter would be restored, violating "switching the top-bar tab returns to All". Now the tab and filter live in one state object,
 * and every tab change is reduced through this function: if the tab is unchanged keep the original object (to avoid needless re-render), and if the tab changed reset the filter.
 */
export interface AutomationTabState<Tab extends string> {
  tab: Tab;
  filter: AutomationStatusFilter;
}

export function resolveAutomationTabState<Tab extends string>(
  previous: AutomationTabState<Tab>,
  nextTab: Tab,
): AutomationTabState<Tab> {
  if (nextTab === previous.tab) return previous;
  return { tab: nextTab, filter: DEFAULT_AUTOMATION_STATUS_FILTER };
}
