import { workflowRunStepCounts, type WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import type { ConversationRow, ConversationRowsPartition } from "@spark/shared/forge-protocol-v4";
import {
  SPARK_WORKFLOWS_FOR_RUN_MAX_CANDIDATES,
  type SparkWorkflowsForRunCandidate,
} from "@spark/shared";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/shared.js";
import { readWorkflowHoleTarget } from "@/ToolCallBlocks/renderers/createWorkflowHoleInput.js";
import { memoizeByRows } from "@/v4/conversationProjectionStore.js";
import {
  isFillWorkflowHoleToolCall,
  isCreateWorkflowToolCall,
  isAmendWorkflowToolCall,
} from "@/lib/workflowToolNames.js";

/**
 * The join from tool card -> dwf run (docs/dynamic-workflow/presentation.md "The tool row").
 *
 * The authoritative source is the `toolCallId` of each run in the `workflowRuns` projection (the schema comment says it is
 * "the correlation key from tool card -> detail page"); under v4 the tool row's own output is left with only the one sentence of prose picked out by
 * `formatCreateWorkflowModelContent`, and structured fields such as `status` / `backgroundTaskId`
 * are simply not on the row.
 *
 * It is a pure function rather than a `useMemo` inside a component: the counting semantics (settled vs observed) is the only rule here
 * worth enumerating exhaustively, and enumerating a Map does not need rendering anything.
 */
export function buildWorkflowRunByToolCallId(
  runs: readonly WorkflowRunState[] | undefined,
): ReadonlyMap<string, WorkflowRunCardSummary> {
  const byToolCallId = new Map<string, WorkflowRunCardSummary>();
  for (const run of runs ?? []) {
    // A run without a toolCallId has no clickable card, and does not enter the table.
    if (!run.toolCallId) continue;
    const { settled, total } = workflowRunStepCounts(run);
    byToolCallId.set(run.toolCallId, {
      runId: run.runId,
      status: run.status,
      ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
      nodesSettled: settled,
      // Scheduled (observed) rather than the total over the whole run: the node count of a dynamic workflow is decided by the script at run time.
      nodesTotal: total,
      agents: run.actors.length,
      // The whole live projection is carried: the timeline inlined in the card needs the light, the pill and the ink.
      run,
      // Resumability is a status bit (the CLI decides it on the run-settled payload by the resume gate, and the reducer carries it over), and the UI does not derive it.
      ...(run.resumable === true ? { resumable: true as const } : {}),
    });
  }
  return byToolCallId;
}

/**
 * The runId-keyed join table (the run-state compact clickable card).
 *
 * The tool row of ResumeWorkflowRun can **never** find the run by toolCallId - in the projection run.toolCallId carries over the original CreateWorkflow row across
 * resume (the deliberate semantics of "the detail page join does not break the chain", do not change); while the display payload of the resume row
 * carries the runId (== backgroundTaskId == workId), and joining the same projection by runId is enough.
 * The identity of the sidebar run tab is also keyed by runId, and opening from a resume row or the original create row hits the same tab.
 */
export function buildWorkflowRunByRunId(
  runs: readonly WorkflowRunState[] | undefined,
): ReadonlyMap<string, WorkflowRunCardSummary> {
  const byRunId = new Map<string, WorkflowRunCardSummary>();
  for (const run of runs ?? []) {
    const { settled, total } = workflowRunStepCounts(run);
    byRunId.set(run.runId, {
      runId: run.runId,
      status: run.status,
      ...(run.stopReason === undefined ? {} : { stopReason: run.stopReason }),
      nodesSettled: settled,
      nodesTotal: total,
      agents: run.actors.length,
      run,
      ...(run.resumable === true ? { resumable: true as const } : {}),
      // The correlation key of an open request: WorkflowRunSidePane uses it to find the CreateWorkflow origin row (the graph and script
      // are all on that row). The resume row's own id cannot be used - its display has no graph.
      ...(run.toolCallId ? { toolCallId: run.toolCallId } : {}),
    });
  }
  return byRunId;
}

/**
 * Which toolCallId to fill into the request when opening the sidebar run view. It is not "the row that was clicked", but **the CreateWorkflow row
 * that started the run** - `WorkflowRunSidePane` uses it to look in the row window for the origin row (the causalityGraph and the original script
 * text hang on that row's display/arguments; the resume row's display has no graph, and filling in its own would make the detail page land on
 * "this workflow graph is not in the visible history"). When the join summary carries the projection's `toolCallId` the projection value is always used; when absent
 * it falls back to the id of the clicked row - when opened from the create row the two are equal anyway.
 *
 * It also blocks overwrite pollution: `openWorkflowRunSidePane` merges an existing tab with `{...existing, ...nextTab}`,
 * and a wrong id in the request would corrupt a tab that was otherwise fine.
 */
export function resolveWorkflowRunOpenToolCallId(
  rowToolCallId: string,
  workflowRun: WorkflowRunCardSummary | undefined,
): string {
  return workflowRun?.toolCallId ?? rowToolCallId;
}

/**
 * runId -> the set of qids on which that run is currently parked. The only data source for the Waiting->Answered flip of the Workflow notification manifest.
 *
 * Key present <=> the run is in the projection (after cold replay the pendingQuestions of a terminal run have been cleared by the reducer's run-settled); the value is a Set (possibly empty = the last one
 * has been answered), and a missing key = the run is not present (evicted by the 8-entry cap, a neutral Question).
 *
 * When pendingQuestions has zero entries the whole key is absent (the existing convention of the workflow-runs schema), collapsing into an empty Set.
 */
export function buildWorkflowRunPendingQuestionsByRunId(
  runs: readonly WorkflowRunState[] | undefined,
): ReadonlyMap<string, ReadonlySet<string>> {
  const byRunId = new Map<string, ReadonlySet<string>>();
  for (const run of runs ?? []) {
    byRunId.set(run.runId, new Set((run.pendingQuestions ?? []).map((question) => question.qid)));
  }
  return byRunId;
}

/**
 * The "launch graph" attached to a row: the graph is a property of the **run**,
 * found by the toolCallId that started the run, regardless of which kind of row it hangs on -
 * - CreateWorkflow tool row: the `causalityGraph` of `display.kind === "create_workflow"`;
 * - a hub direct launch has no tool row: the graph hangs on the `workflowLaunch` metadata
 *   of the launch turn's turnHeader / userInput row (the same toolCallId, the same display schema).
 *
 * An empty graph (the script has not a single ask / files.*) does not deserve an empty track, and is treated as "no graph"; the same judgment as the tool card.
 */
function workflowGraphOfRow(
  row: ConversationRow,
): { toolCallId: string; graph: WorkflowCausalityGraphData } | undefined {
  if (row.kind === "toolCall") {
    const display = row.display;
    if (display?.kind !== "create_workflow") return undefined;
    const graph = display.causalityGraph;
    return graph !== undefined && graph.steps.length > 0
      ? { toolCallId: row.toolCallId, graph }
      : undefined;
  }
  if (row.kind === "turnHeader" || row.kind === "userInput") {
    const launch = row.workflowLaunch;
    const display = launch?.display;
    if (launch === undefined || display?.kind !== "create_workflow") return undefined;
    const graph = display.causalityGraph;
    return graph !== undefined && graph.steps.length > 0
      ? { toolCallId: launch.toolCallId, graph }
      : undefined;
  }
  return undefined;
}

/**
 * The join table from launch toolCallId -> graph, built in one pass over the row window. The end-of-turn run card (three sources: the CreateWorkflow row,
 * the ResumeWorkflowRun row, the direct launch turn) and the run detail / script transcript side panel all take the graph from this one table -
 * "find the graph by launch toolCallId" has only this one implementation. The row window is bounded, and not being able to page back to the origin row in an old conversation is a normal case,
 * not an error: then there is no graph to give, the card falls back to a single-line header, and the side panel says one sentence, "graph unavailable".
 */
export function buildWorkflowGraphByToolCallId(
  rows: readonly ConversationRow[] | undefined,
): ReadonlyMap<string, WorkflowCausalityGraphData> {
  const byToolCallId = new Map<string, WorkflowCausalityGraphData>();
  for (const row of rows ?? []) {
    const found = workflowGraphOfRow(row);
    // The turnHeader and userInput of a launch turn each carry the same metadata: the first seen decides.
    if (found !== undefined && !byToolCallId.has(found.toolCallId)) {
      byToolCallId.set(found.toolCallId, found.graph);
    }
  }
  return byToolCallId;
}

/**
 * runId -> the display of the latest successful fill (the "The model" of "Holes on the timeline" in docs/dynamic-workflow/presentation.md):
 * the output of a `FillWorkflowHole` row is `CreateWorkflowOutput`, and its `causalityGraph` is the graph of the **effective script**
 * - the body of the hole already stands in the hole's position. The card and the side panel take "the latest display whose run id is its own": after a fill it is
 * the fill row's, before that it is the launch row's. The row window is walked once in order, and a later one overrides an earlier one; only successful and compiled rows count (a fill that does not compile
 * connected nothing into the run, and its graph does not belong to this run). The name is carried out of the `fill` block of display (a filled hole has no landing spot on the graph;
 * the row's arguments have no name - the transcript stores only the model's own arguments); the type does not go on the UI.
 */
export interface WorkflowFillGraph {
  graph: WorkflowCausalityGraphData;
  holeLabels: ReadonlyMap<string, { name: string }>;
}

function readFillRow(
  row: ConversationRow,
): { runId: string; holeId: string; name?: string; graph: WorkflowCausalityGraphData } | undefined {
  if (row.kind !== "toolCall" || row.status !== "success") return undefined;
  if (!isFillWorkflowHoleToolCall(row)) return undefined;
  const display = row.display;
  if (display?.kind !== "create_workflow" || display.ok !== true) return undefined;
  const graph = display.causalityGraph;
  if (graph === undefined || graph.steps.length === 0) return undefined;
  const target = readWorkflowHoleTarget(row.input, display.fill);
  if (target?.runId === undefined || target.holeId === undefined) return undefined;
  return {
    runId: target.runId,
    holeId: target.holeId,
    ...(target.name === undefined ? {} : { name: target.name }),
    graph,
  };
}

export function buildWorkflowFillGraphByRunId(
  rows: readonly ConversationRow[] | undefined,
): ReadonlyMap<string, WorkflowFillGraph> {
  const byRunId = new Map<string, WorkflowFillGraph>();
  for (const row of rows ?? []) {
    const fill = readFillRow(row);
    if (fill === undefined) continue;
    // Names accumulate across fills: the graph of a second fill still has the head of the first, and its name is only in the arguments of the first row.
    const labels = new Map(byRunId.get(fill.runId)?.holeLabels ?? []);
    if (fill.name !== undefined) labels.set(fill.holeId, { name: fill.name });
    byRunId.set(fill.runId, { graph: fill.graph, holeLabels: labels });
  }
  return byRunId;
}

/** The only entry for the card and side panel to get the graph: if filled, it is the fill row's graph, otherwise by launch toolCallId (including the graph-borrowing rule for "settings"). */
export function resolveWorkflowRunGraphForRun(
  graphs: ReadonlyMap<string, WorkflowCausalityGraphData>,
  fills: ReadonlyMap<string, WorkflowFillGraph> | undefined,
  toolCallId: string | undefined,
  runId: string | undefined,
  runs: readonly WorkflowRunState[] | undefined,
): WorkflowCausalityGraphData | undefined {
  const fill = runId === undefined ? undefined : fills?.get(runId);
  if (fill !== undefined) return fill.graph;
  return toolCallId === undefined ? undefined : resolveWorkflowRunGraph(graphs, toolCallId, runs);
}

/** The launch toolCallId prefix of a run revised out of "settings" (the agent mints `settings-<uuid>`, docs/dynamic-workflow/launch.md). */
export const WORKFLOW_SETTINGS_TOOL_CALL_PREFIX = "settings-";

/**
 * Get the graph by launch toolCallId, plus the one graph-borrowing rule:
 * before the settings turn of a run revised out of "settings" (`settings-...`) lands - the main agent is in the middle of a conversation turn, and the settings turn has to wait for that turn
 * to end - the row window does not have its graph yet, so it borrows the predecessor's graph via `resumedFrom`: its script is by construction the predecessor's.
 * No other run borrows - a modified script draws a different graph. The predecessor may itself be a "settings", so walk up the chain, with cycle protection.
 */
export function resolveWorkflowRunGraph(
  graphs: ReadonlyMap<string, WorkflowCausalityGraphData>,
  toolCallId: string,
  runs: readonly WorkflowRunState[] | undefined,
): WorkflowCausalityGraphData | undefined {
  const visited = new Set<string>();
  let current: string | undefined = toolCallId;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    const graph = graphs.get(current);
    if (graph !== undefined) return graph;
    if (!current.startsWith(WORKFLOW_SETTINGS_TOOL_CALL_PREFIX)) return undefined;
    const settingsToolCallId: string = current;
    const run: WorkflowRunState | undefined = runs?.find(
      (candidate) => candidate.toolCallId === settingsToolCallId,
    );
    const predecessorId: string | undefined = run?.resumedFrom;
    current =
      predecessorId === undefined
        ? undefined
        : runs?.find((candidate) => candidate.runId === predecessorId)?.toolCallId;
  }
  return undefined;
}

/**
 * The transcript of "which workflow the model saved this run as" (docs/dynamic-workflow/transcript-and-notifications.md
 * "Which workflow a run is saved as"): the successful `SaveWorkflow` rows in the row window, attributed to the run by the
 * `run_id` its arguments claim.
 *
 * This is a **candidate** and not a conclusion: the row only says "the model saved this name at that time", and whether the file is still there and whether it is that copy is resolved again by
 * `workflows/forRun` on the agent side. So output is not read here, and nothing beyond success or failure is judged -
 * rows other than `status === "success"` (compile failures, rejected, still streaming) never became files to begin with.
 *
 * The same discipline as the other joins: a pure function, one pass over the row window, and identity recognized only through the arguments channel (display has no such thing).
 */
export type WorkflowSaveCandidate = SparkWorkflowsForRunCandidate;

function readWorkflowSaveCandidate(
  row: ConversationRow,
): { runId: string; candidate: WorkflowSaveCandidate } | undefined {
  if (row.kind !== "toolCall" || row.toolName !== "SaveWorkflow" || row.status !== "success") {
    return undefined;
  }
  const input = row.input;
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as Record<string, unknown>;
  const runId = typeof record.run_id === "string" ? record.run_id.trim() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (runId.length === 0 || name.length === 0) return undefined;
  const scope = record.scope === "global" || record.scope === "project" ? record.scope : undefined;
  return { runId, candidate: { name, ...(scope === undefined ? {} : { scope }) } };
}

export function buildWorkflowSaveCandidatesByRunId(
  rows: readonly ConversationRow[] | undefined,
): ReadonlyMap<string, readonly WorkflowSaveCandidate[]> {
  const byRunId = new Map<string, WorkflowSaveCandidate[]>();
  for (const row of rows ?? []) {
    const found = readWorkflowSaveCandidate(row);
    if (found === undefined) continue;
    const list = byRunId.get(found.runId) ?? [];
    // Re-saving under the same name (changing metadata and saving again) keeps only one candidate: resolving once gives the same answer as resolving three times.
    if (list.some((entry) => entry.name === found.candidate.name)) continue;
    // The protocol's candidate upper bound is guarded here: of the excess the earliest few are kept (the copy saved first is more likely still there).
    if (list.length >= SPARK_WORKFLOWS_FOR_RUN_MAX_CANDIDATES) continue;
    list.push(found.candidate);
    byRunId.set(found.runId, list);
  }
  return byRunId;
}

/**
 * Bug root cause: SessionPane calls selectWorkflowJoinRows on every snapshot change (every frame while streaming). Identification by name runs several regex
 * normalizations for each tool row, and a session of about 8000 rows spends about 1ms per frame, growing with history length. Protocol rows are immutable, and a content change
 * always produces a new object, so caching the judgment result by row object needs no invalidation logic; a WeakMap also does not extend a row's lifetime.
 * After partitioning the tail segment must be refiltered every frame, and this cache layer spares the unchanged tool rows in the tail segment from repeating the regex normalization.
 */
const workflowJoinToolRowVerdicts = new WeakMap<ConversationRow, boolean>();

function isWorkflowJoinToolRow(row: Extract<ConversationRow, { kind: "toolCall" }>): boolean {
  const cached = workflowJoinToolRowVerdicts.get(row);
  if (cached !== undefined) return cached;
  const verdict =
    row.display?.kind === "create_workflow" ||
    isCreateWorkflowToolCall(row) ||
    isAmendWorkflowToolCall(row) ||
    isFillWorkflowHoleToolCall(row) ||
    row.toolName === "SaveWorkflow";
  workflowJoinToolRowVerdicts.set(row, verdict);
  return verdict;
}

/** Ordinary message frames do not affect the Workflow join; the relevant raw rows are kept, and the caller reuses the dependency after a shallow comparison. */
export function selectWorkflowJoinRows(
  rows: readonly ConversationRow[] | undefined,
): ConversationRow[] {
  return (rows ?? []).filter((row) => {
    if (row.kind === "turnHeader" || row.kind === "userInput")
      return row.workflowLaunch !== undefined;
    return row.kind === "toolCall" && isWorkflowJoinToolRow(row);
  });
}

const workflowJoinRowsByRows = memoizeByRows(selectWorkflowJoinRows);

/**
 * The same result as selectWorkflowJoinRows(history ++ tail); the history segment's result is cached by reference, and only the tail turn is filtered each frame.
 * When the tail turn has no relevant rows the history segment's array is returned directly, and the caller's shallow comparison need not compare item by item either.
 */
export function selectWorkflowJoinRowsInPartition(
  partition: ConversationRowsPartition | null,
): ConversationRow[] {
  if (!partition) return [];
  const history = workflowJoinRowsByRows(partition.history);
  const tail = workflowJoinRowsByRows(partition.tail);
  return tail.length === 0 ? history : [...history, ...tail];
}
