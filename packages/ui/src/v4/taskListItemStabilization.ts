// Reference stabilization of task list rows (shared across lanes).
//
// sessions-index / Controller tasks-index rebuild SparkTaskMeta[] in full on every content frame,
// even when the content has not changed at all (for example only an activity timestamp the list does not consume changed). Downstream treats "a brand-new array reference" as new data:
// the grouped view refreshes its whole tree, the virtualizer re-measures, and the workspace row cache is invalidated - showing up as
// "the whole list on the left reloads while the right side outputs a tool result". Here per-item reference stabilization is done: equivalent content reuses the old object;
// an equivalent whole table reuses the old array, so memos and effects that depend on array/element identity all short-circuit.
import type { SparkTaskMeta } from "@spark/shared";

export function buildTaskListItemIdentityKey(meta: SparkTaskMeta): string {
  return `${meta.workspaceIdentity?.trim() || meta.workspacePath}::${meta.taskId}`;
}

/**
 * Structural equivalence: ignore key insertion order, and treat an `undefined` value as absent (consistent with JSON serialization).
 *
 * `JSON.stringify` is deliberately not used for comparison here: the upstream Controller / tasks-index join builds objects with heavy use of conditional spread
 * (`...(x ? { k: v } : {})`), and the same content with a different key order is never equal as a string, so stabilization would
 * silently degrade into "a brand-new reference every frame" - the "whole list flashes" regression comes back silently, with no error, no log and no metric.
 * Field-by-field comparison makes the equivalence judgment not depend on the implicit assumption of construction order, and also short-circuits at the first difference.
 */
export function areStabilizedValuesEquivalent(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => areStabilizedValuesEquivalent(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined);
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every((key) => areStabilizedValuesEquivalent(leftRecord[key], rightRecord[key]));
}

/** Field-by-field equivalence (nested fields compared structurally; task meta is a small object, so the cost is negligible). */
export function areTaskListItemsEquivalent(left: SparkTaskMeta, right: SparkTaskMeta): boolean {
  return areStabilizedValuesEquivalent(left, right);
}

/** Reference stabilization: equivalent entries reuse the old object; when order and content are all equal the whole old array is reused. */
export function stabilizeTaskListItems<T extends SparkTaskMeta>(previous: T[], next: T[]): T[] {
  if (previous.length === 0) {
    // An empty snapshot is still equivalent; returning a new empty array each time would invalidate the whole directory of a project with no tasks.
    return next.length === 0 ? previous : next;
  }
  const previousByKey = new Map(
    previous.map((meta) => [buildTaskListItemIdentityKey(meta), meta] as const),
  );
  let identical = previous.length === next.length;
  const stabilized = next.map((meta, index) => {
    const previousMeta = previousByKey.get(buildTaskListItemIdentityKey(meta));
    if (previousMeta && areTaskListItemsEquivalent(previousMeta, meta)) {
      if (identical && previous[index] !== previousMeta) {
        identical = false;
      }
      return previousMeta;
    }
    identical = false;
    return meta;
  });
  return identical ? previous : stabilized;
}
