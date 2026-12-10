import type { GitRepositorySummary } from "@spark/shared";
import type {
  BackgroundWorkSummary,
  GoalState,
  PlanState,
  RunningSubagentSummary,
  WorkflowRunState,
} from "@spark/shared/zcode-protocol-v4";
import type { SessionWorkflowPhaseSummary } from "@spark/shared/zcode-protocol-v4";
import {
  deriveSessionWorkflowPhases,
  workflowRunStepCounts,
} from "@spark/shared/zcode-protocol-v4";

export interface ConversationStatusPanelGitModel {
  branchName: string | null;
  headRefType: GitRepositorySummary["headRefType"];
  dirtyFileCount: number;
  added: number;
  removed: number;
  ahead: number;
  behind: number;
  isClean: boolean;
}

export interface ConversationStatusPanelPlanModel {
  items: PlanState["items"];
  displayItems: PlanState["items"];
  completedCount: number;
  waitingCount: number;
  totalCount: number;
}

export interface ConversationStatusPanelRunningSubagent extends RunningSubagentSummary {
  stopControl?: { taskId: string; executionId: string };
}

/**
 * One row of the Workflows section.
 *
 * The fields form three clusters, because each of the three kinds of fact can be absent: `status` / `nodesSettled` / `nodesTotal` come from
 * the `workflowRuns` projection; `title` / `startedAt` are the static metadata of the background task; `workId` /
 * `cancellable` are the precondition of Stop, and appear only while the background task is still running. **Absence is expressed by the field not existing,
 * not by 0 or an empty string** - the rendering layer decides from it whether the row has a status word/step count, a duration, and whether it can be stopped, and a fake
 * 0/0 would display as "not a single step has run". For the reason for the clustering see `buildRunningWorkflowRuns`.
 */
export interface ConversationStatusPanelWorkflowRun {
  /** Identity and React key; a skewed degraded row uses workId in its place (the two are ≡ anyway). */
  runId: string;
  /** When absent the row is not clickable (no detail page tab to open), synonymous with the run having no toolCallId in the projection. */
  toolCallId?: string;
  /** The status word exists only when backed by a run; degraded rows have none. */
  status?: "pending" | "running";
  nodesSettled?: number;
  nodesTotal?: number;
  /**
   * The stage table (declaration order) and the current stage, derived the same way as the sidebar run row (shared `deriveSessionWorkflowPhases`).
   * In the same cluster as `status`: present only when backed by a run; degraded rows have none. Empty array = the script declared no stages.
   */
  phases?: SessionWorkflowPhaseSummary[];
  currentPhase?: string;
  /**
   * Display name. **`title ≡ workId` means "unnamed"**, and the rendering layer swaps in an i18n fallback name on that basis: the core
   * `workflowTaskSubject` fallback chain finally lands on taskId (≡ runId ≡ workId), and the projection copies a non-empty
   * description into title as is - so "the title happens to equal the id" is the only reliable unnamed signal.
   * The model does not do this replacement (i18n does not belong to the model layer), and only guarantees that title is passed through as is.
   */
  title?: string;
  startedAt?: number;
  /** The control handle the stop button needs; present only while the work is still running (an ended work has nothing to cancel). */
  workId?: string;
  cancellable?: boolean;
}

/**
 * The intent of "open the detail page of which run". The session and workspace identity are filled in by the host, and the panel is unaware of scope
 * (it goes through the same handler as the tool card, and there is no second open path).
 *
 * The component layer takes the open-intent type from the model, with no reverse dependency.
 */
export interface ConversationStatusPanelWorkflowRunTarget {
  runId: string;
  toolCallId: string;
  workflowName?: string;
}

/**
 * Panel row -> open intent. No `toolCallId` means null (no detail page tab to open). The name is carried only when really present:
 * `title ≡ runId` is the fallback look of an unnamed run (core's workflowTaskSubject lands on taskId), and freezing the runId
 * into the tab label is worse than the generic fallback name. Panel rows use this single conversion.
 */
export function workflowRunOpenTarget(
  run: ConversationStatusPanelWorkflowRun,
): ConversationStatusPanelWorkflowRunTarget | null {
  if (!run.toolCallId) return null;
  return {
    runId: run.runId,
    toolCallId: run.toolCallId,
    ...(run.title && run.title !== run.runId ? { workflowName: run.title } : {}),
  };
}

export interface ConversationStatusPanelModel {
  hasContent: boolean;
  git: ConversationStatusPanelGitModel | null;
  goal: GoalState | null;
  plan: ConversationStatusPanelPlanModel | null;
  runningBashWorks: BackgroundWorkSummary[];
  runningSubagentWorks: ConversationStatusPanelRunningSubagent[];
  runningWorkflowRuns: ConversationStatusPanelWorkflowRun[];
}

export interface BuildConversationStatusPanelModelInput {
  isOfficeMode?: boolean;
  gitSummary?: GitRepositorySummary | null;
  gitDirtyFileCount?: number;
  gitWorktreeChangeSummary?: { added: number; removed: number } | null;
  goal?: GoalState | null;
  plan?: PlanState | null;
  backgroundWorks?: readonly BackgroundWorkSummary[];
  runningSubagents?: readonly ConversationStatusPanelRunningSubagent[];
  workflowRuns?: readonly WorkflowRunState[];
}

function buildGitModel({
  gitSummary,
  gitDirtyFileCount = 0,
  gitWorktreeChangeSummary,
}: Pick<
  BuildConversationStatusPanelModelInput,
  "gitSummary" | "gitDirtyFileCount" | "gitWorktreeChangeSummary"
>): ConversationStatusPanelGitModel | null {
  if (!gitSummary?.isGitAvailable || !gitSummary.isRepository) {
    return null;
  }
  const added = gitWorktreeChangeSummary?.added ?? 0;
  const removed = gitWorktreeChangeSummary?.removed ?? 0;
  // Before v4 a Git model was created for any Git repository, so a clean repo
  // also hung out the top-right status card; the old ChatView showed Git Tools only when the worktree had row-level changes.
  if (added + removed <= 0) {
    return null;
  }
  const isClean =
    !gitSummary.isDirty &&
    gitDirtyFileCount === 0 &&
    added === 0 &&
    removed === 0 &&
    gitSummary.ahead === 0;

  return {
    branchName: gitSummary.branchName,
    headRefType: gitSummary.headRefType,
    dirtyFileCount: gitDirtyFileCount,
    added,
    removed,
    ahead: gitSummary.ahead,
    behind: gitSummary.behind,
    isClean,
  };
}

function buildPlanModel(plan: PlanState | null | undefined) {
  if (!plan || plan.items.length === 0) {
    return null;
  }
  const completed = plan.items.filter((item) => item.status === "completed");
  return {
    items: plan.items,
    // Regrouping by status would make a Todo jump from its original position to the end of the list when completed, breaking the authoritative order of the TodoWrite
    // snapshot. The original array is fully kept here, and only the renderer is responsible for scrolling and status styling.
    displayItems: plan.items,
    completedCount: completed.length,
    waitingCount: plan.items.length - completed.length,
    totalCount: plan.items.length,
  };
}

/**
 * Workflows section: active runs and workflow background tasks are joined by **workId ≡ runId**.
 *
 * This equation is not a guess, it is an existing fact stated in the schema (the kind comment of `backgroundWorkSummarySchema` and the "workflow" comment of
 * `backgroundResultOriginMetaSchema`); so the join matches directly on the primary key,
 * and does not need the disambiguation of the Agent row, "better not to show a duplicate identity".
 *
 * Either side may be absent on its own, and the handling of absence is clustered by **field meaning**, not cut uniformly by the work's status:
 * - `title` / `startedAt` are static metadata, and are taken from the work whatever its status. If they were dropped together when the work reaches resultPending,
 *   the row of a run that is still running would flash to the i18n fallback name on the spot and lose its duration - a purely visual fault.
 * - `workId` / `cancellable` are the precondition of Stop, and are **given only while the work is still running**: an ended work
 *   has nothing to cancel, and keeping the button would be a Stop that does nothing when clicked.
 * - run present, work entirely absent: still a row (the status word and step count are the projection's own facts), just without title/duration/Stop.
 * - work present, run absent: the CLI is so old that it does not send the `workflowRuns` projection key. Degrade to a row with only title/duration/Stop,
 *   **appended after the run-backed rows** - it has no position in the start order, and inserting it in the middle would fabricate an order.
 *   The whole reason for this fallback is: **the cancel entry must never disappear under any skew**; so degraded rows take only running
 *   works - one with neither a run nor a still-running work has nothing actionable, and showing it would be a dead row.
 */
function buildRunningWorkflowRuns(
  runs: readonly WorkflowRunState[] | undefined,
  workflowWorkByWorkId: ReadonlyMap<string, BackgroundWorkSummary>,
): ConversationStatusPanelWorkflowRun[] {
  const rows: ConversationStatusPanelWorkflowRun[] = [];
  const joinedWorkIds = new Set<string>();
  for (const run of runs ?? []) {
    // pending is also an active state: the run has started and only has not dispatched its first node yet, and hiding it would leave the user
    // seeing a blank gap between "the workflow started" and "the panel shows it".
    if (run.status !== "pending" && run.status !== "running") continue;
    const work = workflowWorkByWorkId.get(run.runId);
    if (work) joinedWorkIds.add(run.runId);
    // The counts come from the same source as the chat compact card (the only implementation is workflowRunStepCounts in @spark/shared: in-table + out-of-table).
    const steps = workflowRunStepCounts(run);
    rows.push({
      runId: run.runId,
      ...(run.toolCallId ? { toolCallId: run.toolCallId } : {}),
      status: run.status,
      nodesSettled: steps.settled,
      nodesTotal: steps.total,
      phases: deriveSessionWorkflowPhases(run),
      ...(run.currentPhase === undefined ? {} : { currentPhase: run.currentPhase }),
      ...(work ? { title: work.title, startedAt: work.startedAt } : {}),
      ...(work?.status === "running"
        ? {
            workId: work.workId,
            // Stoppable by default, same as the Agent row's `!== false`: being able to stop without giving a button is worse than the reverse.
            cancellable: work.cancellable !== false,
          }
        : {}),
    });
  }
  // Order = projection runs order = start order, and the model does not sort; reordering would make panel rows jump on every projection update.
  for (const [workId, work] of workflowWorkByWorkId) {
    if (joinedWorkIds.has(workId) || work.status !== "running") continue;
    rows.push({
      runId: workId,
      workId,
      title: work.title,
      startedAt: work.startedAt,
      cancellable: work.cancellable !== false,
    });
  }
  return rows;
}

export function buildConversationStatusPanelModel(
  input: BuildConversationStatusPanelModelInput,
): ConversationStatusPanelModel {
  const git = input.isOfficeMode ? null : buildGitModel(input);
  const goal = input.goal ?? null;
  const plan = buildPlanModel(input.plan);
  const runningBashWorks: BackgroundWorkSummary[] = [];
  const workflowWorkByWorkId = new Map<string, BackgroundWorkSummary>();
  for (const work of input.backgroundWorks ?? []) {
    if (work.kind === "workflow") {
      // "workflow" (workflow run) used to be listed together with bash under Terminals, which was a documented mislabel to keep the stop entry;
      // now it has its own Workflows section, so it enters the workflow join table **only** by workId ≡ runId.
      // Leaving it in runningBashWorks would make the same run appear once in each of two sections.
      //
      // This branch is **taken before the running gate**: the title and start time are still valid for an ended work (see
      // the clustering note of buildRunningWorkflowRuns), and the judgment of status is left to be done there by field. workId is the
      // primary key, and a duplicate means upstream corruption, so no disambiguation is done.
      workflowWorkByWorkId.set(work.workId, work);
      continue;
    }
    if (work.status !== "running") continue;
    if (work.kind === "bash") {
      runningBashWorks.push(work);
    }
  }
  // A subagent's Stop eligibility is given explicitly by the running projection; the old backgroundWorks may lag or lack rows,
  // and joining by childSessionId would wrongly hang another task's control handle on a directory row.
  const runningSubagentWorks = [...(input.runningSubagents ?? [])];

  const runningWorkflowRuns = buildRunningWorkflowRuns(input.workflowRuns, workflowWorkByWorkId);

  return {
    git,
    goal,
    plan,
    runningBashWorks,
    runningSubagentWorks,
    runningWorkflowRuns,
    hasContent: Boolean(
      git ||
      goal ||
      plan ||
      runningBashWorks.length > 0 ||
      runningSubagentWorks.length > 0 ||
      runningWorkflowRuns.length > 0,
    ),
  };
}
