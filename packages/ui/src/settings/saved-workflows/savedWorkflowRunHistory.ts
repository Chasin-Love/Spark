// Grouping and presentation of run history.
// Ownership is by `dwf_run.name === workflow name` only; a run for which the model chose another name belongs to no workflow, rather than being guessed.
import type { SparkSavedWorkflowRun, SparkSavedWorkflowRunStatus } from "@spark/shared";

/** The row with the latest `updatedAt` under each name (the server returns in descending time_updated, and only the first seen is taken here). */
export function lastRunByWorkflowName(
  runs: readonly SparkSavedWorkflowRun[],
): Map<string, SparkSavedWorkflowRun> {
  const byName = new Map<string, SparkSavedWorkflowRun>();
  const sorted = [...runs].sort((left, right) => right.updatedAt - left.updatedAt);
  for (const run of sorted) {
    if (run.name === undefined || byName.has(run.name)) continue;
    byName.set(run.name, run);
  }
  return byName;
}

type SavedWorkflowRunBadgeKind = "completed" | "errored" | "running" | "stopped" | "never";

/**
 * The four states of the card "Last run" badge + "Not yet run". pending and running are both drawn as the active state.
 * The terminal vocabulary is errored / stopped; the old CLI may still emit
 * `failed` / `cancelled`, which are folded in with the same semantics rather than leaving the badge absent.
 */
export function savedWorkflowRunBadgeKind(
  status: SparkSavedWorkflowRunStatus | "errored" | "stopped" | "failed" | "cancelled" | undefined,
): SavedWorkflowRunBadgeKind {
  switch (status) {
    case undefined:
      return "never";
    case "pending":
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "errored":
    case "failed":
      return "errored";
    case "stopped":
    case "cancelled":
      return "stopped";
  }
}

/** Argument chip of a run history row: `key=value`, with the value compacted as JSON. */
export function formatSavedWorkflowRunArgs(args: Record<string, unknown> | undefined): string[] {
  if (!args) return [];
  return Object.entries(args).map(
    ([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`,
  );
}

/** Duration of one run (milliseconds); for a non-terminal state it is counted up to now. */
export function savedWorkflowRunDurationMs(run: SparkSavedWorkflowRun, now: number): number {
  const end = run.status === "pending" || run.status === "running" ? now : run.updatedAt;
  return Math.max(0, end - run.createdAt);
}

export function formatSavedWorkflowTokens(spent: number): string {
  if (!Number.isFinite(spent)) return "—";
  if (spent >= 1_000_000) return `${(spent / 1_000_000).toFixed(1)}M`;
  if (spent >= 1_000) return `${(spent / 1_000).toFixed(1)}k`;
  return String(Math.round(spent));
}
