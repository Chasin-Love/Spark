import type { ConversationRow, ToolCallRow } from "@spark/shared/forge-protocol-v4";
import type { WorkflowDraftPosition } from "@/ToolCallBlocks/shared.js";
import {
  isPlainRecord,
  readWorkflowAmendTarget,
} from "@/ToolCallBlocks/renderers/createWorkflowInput.js";
import { isAmendWorkflowToolCall, isCreateWorkflowToolCall } from "@/lib/workflowToolNames.js";

/**
 * The join table from workflow tool rows -> draft position (draft number and whether already superseded), built in one pass over the row window
 *
 * A script that does not compile is not a failure: nothing ran, the diagnostics went back to the model, and the model fixed it and submitted again. The card has to say "which draft" and "whether there is
 * a newer draft after this", and neither fact is on a single row; they can only be read out of the row order; this is the only implementation of the reading, and the card only reads the result.
 *
 * Rules:
 * - Lineage: the tool name, plus the predecessor `run_id` for a revision. Creates are counted among creates, and the revisions of each run are each counted from 1;
 * - Draft number: 1 + the number of rows of the same lineage, in the same turn, that failed to compile (`ok === false`) since the last successful compile (`display.ok === true`);
 *   a row without display (streaming, awaiting confirmation, rejected, canceled) neither counts nor resets; a new turn counts from 1;
 * - Superseded: there is a later row of the same lineage in the window (a later row in the same turn or in a later turn both count).
 *
 * The row window is bounded: when earlier drafts slide out of the window the draft number comes out too small. The draft number is only for display, and has no other reader.
 */
export function buildWorkflowDraftByToolCallId(
  rows: readonly ConversationRow[] | undefined,
): ReadonlyMap<string, WorkflowDraftPosition> {
  const byToolCallId = new Map<string, WorkflowDraftPosition>();
  // Lineage -> the toolCallId of that lineage's latest row (used to mark it as superseded when a later row appears).
  const latestByLineage = new Map<string, string>();
  // "Lineage + turn" -> the number of consecutive failures since the last successful compile.
  const failuresByLineageTurn = new Map<string, number>();

  for (const row of rows ?? []) {
    if (row.kind !== "toolCall") continue;
    const lineage = workflowDraftLineage(row);
    if (lineage === undefined) continue;

    const previous = latestByLineage.get(lineage);
    if (previous !== undefined) {
      const position = byToolCallId.get(previous);
      if (position !== undefined) byToolCallId.set(previous, { ...position, superseded: true });
    }
    latestByLineage.set(lineage, row.toolCallId);

    const turnKey = `${lineage}\u0000${row.turnId}`;
    const failures = failuresByLineageTurn.get(turnKey) ?? 0;
    byToolCallId.set(row.toolCallId, { ordinal: failures + 1, superseded: false });

    const compiled = readCompiled(row);
    if (compiled === false) failuresByLineageTurn.set(turnKey, failures + 1);
    if (compiled === true) failuresByLineageTurn.set(turnKey, 0);
  }
  return byToolCallId;
}

function workflowDraftLineage(row: ToolCallRow): string | undefined {
  if (isAmendWorkflowToolCall(row)) {
    return `amend\u0000${readWorkflowAmendTarget(row.input) ?? ""}`;
  }
  return isCreateWorkflowToolCall(row) ? "create" : undefined;
}

/**
 * Whether this row compiled: `true` / `false` read from display, and `undefined` when there is no display.
 * The canonical position of display is `output.display`, and the top-level `display` is the compatibility channel for old snapshots
 * (the same priority as `toolCallRowToLegacyNode`; once the two readings diverge, the card and the draft number will each tell a different story).
 */
function readCompiled(row: ToolCallRow): boolean | undefined {
  const display: unknown = row.output?.display ?? row.display;
  if (!isPlainRecord(display) || display.kind !== "create_workflow") return undefined;
  return typeof display.ok === "boolean" ? display.ok : undefined;
}
