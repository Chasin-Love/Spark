// The canonical implementation of delta application semantics (pure function).
// This is part of the protocol semantics: the "semantic preservation" of coalesce takes this function as the judge:
// applyAll(s, coalesce(ds)) must be byte for byte identical to applyAll(s, ds) (golden test).
// The apply logic of the client store is a hosted rewrite of this function and must not introduce extra branches.
import type { StreamablePath } from "./core.js";
import type { ConversationDelta } from "./delta.js";
import type { ConversationRow } from "./rows.js";
import type { ConversationSnapshot } from "./snapshot.js";
import { applyWorkflowRunRemoved, applyWorkflowRunUpdated } from "./workflow-runs-delta.js";

/**
 * For the server's use only, in batch reduction inside an unpublished candidate snapshot.
 *
 * When cold recovery calls the immutable apply one by one, every append/upsert copies the rows.window that grows with history,
 * and looks up the rowId linearly again, so a long session degrades to O(N^2). The candidate snapshot is not yet visible outside,
 * so the same array and incremental index can be reused inside this explicit isolation boundary; ordinary clients still use the immutable
 * semantics above, so that a published snapshot is not tampered with by later events.
 */
export interface MutableConversationSnapshotAccumulator {
  snapshot: ConversationSnapshot;
  rowIndexById: Map<number, number>;
}

export function createMutableConversationSnapshotAccumulator(
  snapshot: ConversationSnapshot,
): MutableConversationSnapshotAccumulator {
  const window = [...snapshot.rows.window];
  return {
    snapshot: {
      ...snapshot,
      rows: { ...snapshot.rows, window },
    },
    rowIndexById: new Map(window.map((row, index) => [row.rowId, index])),
  };
}

// row.delta is only allowed to act on streaming-state rows (Sec. 4.4.4 invariant, guaranteed by the server).
// This function is implemented per protocol semantics as: no-op when the path does not exist / the row does not exist (Sec. 4.3: a patch hitting an unloaded row = no-op).
function appendToRow(
  row: ConversationRow,
  path: StreamablePath,
  append: string,
): ConversationRow {
  switch (path) {
    case "text":
      if (row.kind === "assistantText" || row.kind === "reasoning") {
        return { ...row, text: row.text + append };
      }
      return row;
    case "inputText":
      if (row.kind === "toolCall") {
        return { ...row, inputText: row.inputText + append };
      }
      return row;
    case "output.text":
      if (row.kind === "toolCall" && row.output) {
        return {
          ...row,
          output: { ...row.output, text: row.output.text + append },
        };
      }
      return row;
    case "summaryText":
      if (row.kind === "subagent") {
        return { ...row, summaryText: row.summaryText + append };
      }
      return row;
  }
}

/** Apply a single delta and return the new snapshot (the argument is not modified). */
export function applyConversationDelta(
  snapshot: ConversationSnapshot,
  delta: ConversationDelta,
): ConversationSnapshot {
  switch (delta.op) {
    case "row.appended":
      return {
        ...snapshot,
        rows: {
          ...snapshot.rows,
          window: [...snapshot.rows.window, delta.row],
          totalCount: snapshot.rows.totalCount + 1,
          firstRowId: snapshot.rows.firstRowId ?? delta.row.rowId,
        },
      };
    case "row.upserted": {
      // rowId is unique within the window (rows.ts: monotonic within a session, never reused), so searching from the tail gives the same result as searching from the head.
      // The target of upsert/delta is almost always a streaming row at the tail; findIndex from the head would make every delta scan the whole history.
      const index = snapshot.rows.window.findLastIndex(
        (row) => row.rowId === delta.row.rowId,
      );
      // Sec. 4.3: an unloaded rowId = no-op (an evicted row can only be retrieved via rows/range).
      if (index === -1) return snapshot;
      const window = [...snapshot.rows.window];
      window[index] = delta.row;
      return { ...snapshot, rows: { ...snapshot.rows, window } };
    }
    case "row.removed": {
      const window = snapshot.rows.window.filter(
        (row) => row.rowId < delta.fromRowId,
      );
      const removed = snapshot.rows.window.length - window.length;
      const removesEntireActiveBranch =
        snapshot.rows.firstRowId !== null && delta.fromRowId <= snapshot.rows.firstRowId;
      return {
        ...snapshot,
        rows: {
          ...snapshot.rows,
          window,
          // After the first turn of a rewind, rowId keeps increasing monotonically; if the old firstRowId were kept, the UI would
          // misjudge the rowId hole left by the old branch as "load earlier". Both the full window and the tail window must, when trimming from the first row,
          // clear the active-branch paging anchor and count, and the next append establishes a new first row.
          totalCount: removesEntireActiveBranch
            ? 0
            : Math.max(0, snapshot.rows.totalCount - removed),
          firstRowId: removesEntireActiveBranch ? null : snapshot.rows.firstRowId,
        },
      };
    }
    case "row.delta": {
      const index = snapshot.rows.window.findLastIndex(
        (row) => row.rowId === delta.rowId,
      );
      const target = snapshot.rows.window[index];
      if (index === -1 || target === undefined) return snapshot;
      const window = [...snapshot.rows.window];
      window[index] = appendToRow(target, delta.path, delta.append);
      return { ...snapshot, rows: { ...snapshot.rows, window } };
    }
    case "state.updated":
      // Key-level whole replacement: keys present in the patch overwrite, never deep merge.
      return { ...snapshot, ...delta.patch };
    case "pluginUi.resourceUpdated":
    case "pluginUi.resourceListChanged":
    case "pluginUi.instanceClosed":
    case "pluginUi.appToolCall":
      // live-only notification / mailbox delivery: does not change the snapshot, and is dispatched separately by the renderer.
      return snapshot;
    // workflowRuns is the only state key with an incremental opening (the comment in delta.ts says why). The rules live entirely
    // in workflow-runs-delta.ts: both twins only forward to it, so there is no room for the semantics on the two sides to drift apart.
    case "workflowRun.updated":
      return {
        ...snapshot,
        workflowRuns: applyWorkflowRunUpdated(snapshot.workflowRuns, delta),
      };
    case "workflowRun.removed":
      return {
        ...snapshot,
        workflowRuns: applyWorkflowRunRemoved(snapshot.workflowRuns, delta),
      };
  }
}

/** Apply a series of deltas in order. */
export function applyConversationDeltas(
  snapshot: ConversationSnapshot,
  deltas: readonly ConversationDelta[],
): ConversationSnapshot {
  let current = snapshot;
  for (const delta of deltas) {
    current = applyConversationDelta(current, delta);
  }
  return current;
}

/**
 * Apply a single delta in place on an unpublished candidate snapshot; the semantics must be consistent with applyConversationDelta.
 * The caller must not expose accumulator.snapshot to subscribers and then keep calling this function.
 */
export function applyConversationDeltaMutable(
  accumulator: MutableConversationSnapshotAccumulator,
  delta: ConversationDelta,
): void {
  const snapshot = accumulator.snapshot;
  switch (delta.op) {
    case "row.appended":
      accumulator.rowIndexById.set(delta.row.rowId, snapshot.rows.window.length);
      snapshot.rows.window.push(delta.row);
      snapshot.rows.totalCount += 1;
      snapshot.rows.firstRowId ??= delta.row.rowId;
      return;
    case "row.upserted": {
      const index = accumulator.rowIndexById.get(delta.row.rowId);
      if (index === undefined) return;
      snapshot.rows.window[index] = delta.row;
      return;
    }
    case "row.removed": {
      const removesEntireActiveBranch =
        snapshot.rows.firstRowId !== null && delta.fromRowId <= snapshot.rows.firstRowId;
      let writeIndex = 0;
      for (const row of snapshot.rows.window) {
        if (row.rowId >= delta.fromRowId) continue;
        snapshot.rows.window[writeIndex] = row;
        writeIndex += 1;
      }
      const removed = snapshot.rows.window.length - writeIndex;
      snapshot.rows.window.length = writeIndex;
      snapshot.rows.totalCount = removesEntireActiveBranch
        ? 0
        : Math.max(0, snapshot.rows.totalCount - removed);
      snapshot.rows.firstRowId = removesEntireActiveBranch ? null : snapshot.rows.firstRowId;
      accumulator.rowIndexById.clear();
      snapshot.rows.window.forEach((row, index) => accumulator.rowIndexById.set(row.rowId, index));
      return;
    }
    case "row.delta": {
      const index = accumulator.rowIndexById.get(delta.rowId);
      if (index === undefined) return;
      const target = snapshot.rows.window[index];
      if (target === undefined) return;
      snapshot.rows.window[index] = appendToRow(target, delta.path, delta.append);
      return;
    }
    case "state.updated":
      // Same as the immutable implementation: keys present in the patch are replaced whole, no deep merge.
      Object.assign(snapshot, delta.patch);
      return;
    case "pluginUi.resourceUpdated":
    case "pluginUi.resourceListChanged":
      return;
    // Calls the same pure function as the immutable implementation: workflowRuns is a state key not a rows window, so there is no "in-place append" to optimize,
    // and accumulator.snapshot is already the candidate snapshot's own object, so assigning a new container does not touch the published snapshot.
    case "workflowRun.updated":
      snapshot.workflowRuns = applyWorkflowRunUpdated(snapshot.workflowRuns, delta);
      return;
    case "workflowRun.removed":
      snapshot.workflowRuns = applyWorkflowRunRemoved(snapshot.workflowRuns, delta);
  }
}

/** Apply a series of deltas in place in order, applicable only to an unpublished candidate snapshot. */
export function applyConversationDeltasMutable(
  accumulator: MutableConversationSnapshotAccumulator,
  deltas: readonly ConversationDelta[],
): void {
  for (const delta of deltas) applyConversationDeltaMutable(accumulator, delta);
}
