import type {
  V4ConversationWorkflowRunSummary,
  WorkflowRunState,
} from "@spark/shared/forge-protocol-v4";

/**
 * The pure model of the run directory, with the journal as the single source of truth.
 *
 * The "Ended - N" on the footer row of the task list page and those rows in the directory page **must come from the same filter and the same bucketing**.
 * If split into two implementations, the footer could show 5 while opening the directory gives only 4 rows.
 * So only two entries are exported here, and the count by construction == the length of the ended list (see `countEndedWorkflowRuns` at the end of the file).
 */

/**
 * The number of entries for one directory fetch.
 *
 * **Both callers must use the same value**: the directory page and the task list's count each hold a hook
 * instance, and a different depth means a different convention (the CLI-side default is 16 and the cap 64,
 * see `DEFAULT_LIST_RUNS_LIMIT` in `dynamic-workflow-run-service.ts`). Take the cap rather than the default:
 * this page is all the history the user can see, and a 64-row journal summary is a bounded, cheap read.
 */
export const WORKFLOW_RUN_DIRECTORY_LIMIT = 64;

/**
 * One row in the directory. It is the summary of the discovery query, only tightening `toolCallId` to required - **the removal happens when the table is built**,
 * so downstream (the page, the count) never gets a row whose detail page cannot be opened, and there is no need for each to judge it again.
 */
export type WorkflowRunDirectoryRow = V4ConversationWorkflowRunSummary & { toolCallId: string };

interface WorkflowRunDirectory {
  /** `pending` / `running`: the ones still moving. */
  running: WorkflowRunDirectoryRow[];
  /** `completed` / `errored` / `stopped`: one bucket, and the status word on the row is responsible for stating the outcome. */
  ended: WorkflowRunDirectoryRow[];
  /**
   * Whether this page has been filled (there may be more after it). Judged by the **number of entries the query returned**, not by the number of rows after filtering:
   * when a page is all old runs lacking `toolCallId`, there are zero rows on screen, yet "that's all there is" would be a lie.
   */
  truncated: boolean;
}

/**
 * A run lacking `toolCallId` cannot open a detail page (the `workflow-run` tab needs it to find the static graph row in the parent session projection),
 * and the user chose to remove them entirely rather than grey them out. The cost: old runs from before
 * `tool_call_id` was persisted are therefore unreachable in the GUI.
 */
function hasDetailAnchor(
  summary: V4ConversationWorkflowRunSummary,
): summary is WorkflowRunDirectoryRow {
  return summary.toolCallId !== undefined;
}

function isEnded(summary: V4ConversationWorkflowRunSummary): boolean {
  return summary.status !== "pending" && summary.status !== "running";
}

/**
 * An absent summary (not yet queried / capability absent) is an empty directory just like zero entries: the caller tells the two apart by the hook's `null` and `[]`,
 * and the model does not get involved - it only does the bucketing.
 *
 * **No sorting**: the order = the query order = most recently updated first (sorting is in the CLI storage layer). Reordering here amounts to
 * competing with the storage layer for the same decision, and once the two disagree, the list would jump positions on every refetch.
 */
export function buildWorkflowRunDirectory(
  summaries: readonly V4ConversationWorkflowRunSummary[] | null | undefined,
): WorkflowRunDirectory {
  const rows = (summaries ?? []).filter(hasDetailAnchor);
  return {
    running: rows.filter((row) => !isEnded(row)),
    ended: rows.filter(isEnded),
    truncated: (summaries?.length ?? 0) >= WORKFLOW_RUN_DIRECTORY_LIMIT,
  };
}

/**
 * The count on the footer row of the task list page. It goes through the same table-building function, so it is **always equal** to the number of rows in the ended segment of the directory page -
 * this invariant is the reason this module exists, so do not take a shortcut at the call site with `summaries.filter(...)`.
 */
export function countEndedWorkflowRuns(
  summaries: readonly V4ConversationWorkflowRunSummary[] | null | undefined,
): number {
  return buildWorkflowRunDirectory(summaries).ended.length;
}

/**
 * The trigger key for "should this journal summary be refetched", derived from the **live projection**.
 *
 * The shape is "run count + settled count", because the directory expresses only two things: whether a row exists, and which segment it is in. So
 * - a newly started run -> the former moves (it must appear in "Running");
 * - a run finishing -> the latter moves (it must move to "Ended");
 * - node-level progress -> neither moves.
 *
 * The last one is the point of this key. The projection's `revision` is raised on every engine event, and using it as a trigger would turn
 * a paginated read into a stream that follows events, while the reader sees no difference on the directory page.
 *
 * **The two surfaces share this one derivation** (the task list's count and the directory page), for the same reason as `countEndedWorkflowRuns`:
 * consistent convention is not enough, freshness must be consistent too - the invalidation that was actually measured was exactly "the island updated, and the page it opened did not".
 */
export function workflowRunDirectoryRefreshKey(
  runs: readonly WorkflowRunState[] | null | undefined,
): string {
  const all = runs ?? [];
  const settled = all.filter((run) => run.status !== "pending" && run.status !== "running").length;
  return `${all.length}:${settled}`;
}
