import type {
  WorkflowLaunchMeta,
  WorkflowSettingsAmendMeta,
} from "@spark/shared/zcode-protocol-v4";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/fileSummaryTypes.js";
import { readWorkflowName } from "@/ToolCallBlocks/renderers/createWorkflowInput.js";
import type { AssistantWorkRow } from "@/v4/conversationTurnFlowItems.js";
import type { WorkflowFillGraph } from "@/v4/workflowRunCardJoin.js";

/**
 * Resolution of the end-of-turn run card: which **sources** in this turn name
 * one run. A pure function, following the same seam as `resolveCronAutomationTurnCards`.
 *
 * Three sources, one rule - every source that names a runId produces a card:
 * - The direct launch turn (`unit.workflowLaunch`): the metadata carries its own runId / toolCallId /
 *   name; it is the only presentation of this turn (the user row is not visible).
 * - The CreateWorkflow row: joined by toolCallId (the projection's `run.toolCallId` is the launch row); the row itself does not name a runId,
 *   so a row that did not join to a run (rejected / does not compile) has no card.
 * - The ResumeWorkflowRun row: the display payload carries the runId (the projection's toolCallId carries over the launch row across resume, and lookup by toolCallId
 *   never finds it).
 *
 * The graph is a property of the run: fetch it from the host-built graph table by the run's **launch** toolCallId, regardless of which kind of row the card hangs on - the resume row
 * therefore gets the same graph as the launch row. A source that cannot join to the live projection (evicted / cold recovery) still produces a card, with `summary` absent, and the card falls back to a neutral
 * single line. Only one card is produced per run in the same turn (the first-seen source).
 *
 * One exception: a **settings turn that takes effect in place** (`rowOnly`) names a run yet neither started nor resumed it - it only changed
 * that run's concurrency cap. That run's card is already in the turn that started it, so this source produces only the row above.
 */
export interface WorkflowTurnDigest {
  key: string;
  /** The source id this card hangs on (when opening the side panel it is swapped for the launch row id via `resolveWorkflowRunOpenToolCallId`). */
  toolCallId: string;
  runId: string;
  /** The script `name`; when absent the renderer localizes a fallback name. */
  name: string | undefined;
  graph: WorkflowCausalityGraphData | undefined;
  /** The name and type of a filled hole (brought by the fill row's arguments); only a run that has been filled has it. */
  holeLabels?: WorkflowFillGraph["holeLabels"];
  /** The join summary of the live projection; absent = the run is not in the projection, and the card falls back to a neutral single line ("Ended"). */
  summary: WorkflowRunCardSummary | undefined;
  /**
   * Settings turn: which run this card's run was revised from by "settings", and what changed.
   * When present there is one extra line above the card, "Settings adjusted - ..."; `at` is the time of that turn.
   */
  settings?: { amend: WorkflowSettingsAmendMeta; at?: number };
  /**
   * **Produces only that line and no card**: a settings turn that takes effect in place (it changes only the concurrency cap, the run is still in flight, and `amend` carries no
   * `predecessorRunId`; docs/dynamic-workflow/concurrency.md). The run it names has not been replaced and its identity has not changed,
   * and the card is already in the turn that started it - drawing another here would read as a second run. Always present together with `settings`.
   */
  rowOnly?: true;
}

interface WorkflowTurnDigestSource {
  workflowLaunch?: WorkflowLaunchMeta;
  assistantWorkRows: readonly AssistantWorkRow[];
  /** The start time of this turn (the time of the settings-turn line). */
  startedAt?: number;
}

interface WorkflowTurnDigestJoin {
  byToolCallId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  byRunId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  graphByToolCallId?: ReadonlyMap<string, WorkflowCausalityGraphData>;
  /** runId -> the latest filled effective script graph (`buildWorkflowFillGraphByRunId`): after a fill the card takes it, not the launch row's. */
  fillGraphByRunId?: ReadonlyMap<string, WorkflowFillGraph>;
}

export function resolveWorkflowTurnDigests(
  unit: WorkflowTurnDigestSource,
  join: WorkflowTurnDigestJoin,
): WorkflowTurnDigest[] {
  const digests: WorkflowTurnDigest[] = [];
  const seen = new Set<string>();
  // The graph is a property of the run (the "The model" of "Holes on the timeline" in docs/dynamic-workflow/presentation.md):
  // a filled run takes the graph of the latest fill row, otherwise by launch toolCallId.
  const graphOf = (originToolCallId: string | undefined, runId: string) =>
    join.fillGraphByRunId?.get(runId)?.graph ??
    (originToolCallId === undefined ? undefined : join.graphByToolCallId?.get(originToolCallId));

  const launch = unit.workflowLaunch;
  if (launch !== undefined) {
    // A settings turn that takes effect in place: `amend` carries no predecessorRunId (absent means "no predecessor, what is changed is itself",
    // workflow-row-meta.ts). It is the only source that names a run but did not "start / resume it", so it
    // **does not take** this turn's card slot - a source that really started this run in the same turn produces its card as usual.
    const rowOnly = launch.amend !== undefined && launch.amend.predecessorRunId === undefined;
    if (!rowOnly) seen.add(launch.runId);
    digests.push({
      graph: graphOf(launch.toolCallId, launch.runId),
      ...(join.fillGraphByRunId?.get(launch.runId) === undefined
        ? {}
        : { holeLabels: join.fillGraphByRunId.get(launch.runId)!.holeLabels }),
      key: `launch:${launch.toolCallId}`,
      name: launch.name,
      runId: launch.runId,
      summary: join.byRunId?.get(launch.runId),
      toolCallId: launch.toolCallId,
      ...(rowOnly ? { rowOnly: true as const } : {}),
      ...(launch.amend === undefined
        ? {}
        : {
            settings: {
              amend: launch.amend,
              ...(unit.startedAt === undefined ? {} : { at: unit.startedAt }),
            },
          }),
    });
  }

  for (const row of unit.assistantWorkRows) {
    if (row.kind !== "toolCall") continue;
    const created = join.byToolCallId?.get(row.toolCallId);
    if (created !== undefined) {
      if (seen.has(created.runId)) continue;
      seen.add(created.runId);
      digests.push({
        graph: graphOf(row.toolCallId, created.runId),
        ...(join.fillGraphByRunId?.get(created.runId) === undefined
          ? {}
          : { holeLabels: join.fillGraphByRunId.get(created.runId)!.holeLabels }),
        key: `${row.rowId}:${row.toolCallId}`,
        name: readWorkflowName(row.input),
        runId: created.runId,
        summary: created,
        toolCallId: row.toolCallId,
      });
      continue;
    }
    if (row.display?.kind !== "resume_workflow_run") continue;
    const runId = row.display.runId;
    if (seen.has(runId)) continue;
    seen.add(runId);
    const resumed = join.byRunId?.get(runId);
    digests.push({
      // The launch row id is known only when joined to the projection; a resume card that is not in the projection has no graph to find.
      graph: graphOf(resumed?.toolCallId, runId),
      ...(join.fillGraphByRunId?.get(runId) === undefined
        ? {}
        : { holeLabels: join.fillGraphByRunId.get(runId)!.holeLabels }),
      key: `${row.rowId}:${row.toolCallId}`,
      name: undefined,
      runId,
      summary: resumed,
      toolCallId: row.toolCallId,
    });
  }
  return digests;
}
