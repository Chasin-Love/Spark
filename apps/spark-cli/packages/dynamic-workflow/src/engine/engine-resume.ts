/**
 * The run-level state the resume branch restores from the journal (docs/execution-engine.md "Resume by replay" and
 * "Reading the journal"): the settle-order gate, each actor recorded ask count, the report count, artifact state.
 *
 * Split reason: engine.ts hit the oxlint max-lines limit (400 lines).
 *
 * Node rows are read once, only the wanted columns: work rows without results (the order gate and ask counting only look at kind / status / coordinates),
 * artifact rows with results (the member family and version live on `result`, bounded), report rows counted by count and bytes, never read - a
 * run can have 65,536 items of 1 GiB total, and restoring their counts needs none of them read into memory.
 */

import { rememberArtifactRow } from "./engine-artifacts.js";
import type { EngineState, ReportTally } from "./engine-state.js";
import { readReplayRows, recoverSettleOrder, type ReplaySettleOrder } from "./replay-order.js";
import type { AskScheduler } from "./scheduler.js";

export function restoreFromJournal(
  state: EngineState,
  scheduler: AskScheduler,
): { replaySettleOrder: ReplaySettleOrder; reportTally: ReportTally } {
  const { workRows, artifactRows } = readReplayRows(state.journal, state.runId);
  // The settle order is restored from this run's own events (this gate is part of replay correctness, not an observation surface: site ordinals depend on
  // call arrival order, and the arrival order of a fan-out can only be reproduced by the first-born settle order).
  const replaySettleOrder = recoverSettleOrder(state.journal, state.runId, [
    ...workRows,
    ...artifactRows,
  ]);
  scheduler.seedRecordedAsks(workRows);
  // Artifact state and the report count are restored together: id attribution (kind, preset spec) and the successful version count all derive from journal rows,
  // so after a crash recovery version 3 is still version 3, not counted again from 1.
  for (const node of artifactRows) {
    if (node.status !== "completed") continue;
    rememberArtifactRow(state, node.artifactId, node.result);
  }
  // The report count is restored from kind:"report" rows: the caps are run-level and must be continuous across resumes. The count is count(*),
  // the bytes the sum of result_json bytes - SQLite reads lengths from row headers, never reading out a single item.
  return {
    replaySettleOrder,
    reportTally: {
      count: state.journal.countNodes(state.runId, "report"),
      bytes: state.journal.sumResultBytes(state.runId, "report"),
    },
  };
}
