// ============================================================
// Key-level increments of workflowRuns: diff (producer side), apply (consumer side) and canonical key order
// ============================================================
// Why it exists: `workflowRuns` is a **high-frequency** state key, while the semantics of `state.updated` are key-level whole replacement.
// One engine event changes only one node, yet the whole table is re-sent: O(N) bytes per event, O(N^2) over a run.
// Nodes/subagents pressed at 256, a wide fan-out silently dropping instances as soon as it hits the bound: the root of both is here. This module works out "what this step
// changed", so that the bytes on the wire are proportional to the **amount of change**, rather than to the size of the state.
//
// Three structural facts; know them before reading the code below, or a few places will look like fallbacks:
//   1. The reducer only **evicts** terminal entries when the table is full, and never reorders (workflow-runs-eviction.ts). So the diff's
//      fast path is still index-aligned comparison, falling back to the keyed path to work out "which left" only when alignment fails; when a reorder really happens
//      it cannot recognize it, and can only re-send the whole key (see RESYNC).
//   2. The reducer builds new objects only for the **changed run**, and keeps references unchanged for the other runs and unchanged entries. So
//      the first gate of the diff is reference comparison, and deep comparison happens only on the run that really moved.
//   3. Correctness never depends on references: reference equality is only a fast path, and when unequal it always falls back to structural comparison.
//
// Contract (pinned by the property tests): for any pair (prior, next) produced by the reducer,
// `JSON.stringify(applyAll(snapshot carrying prior, diff(prior, next)).workflowRuns) === JSON.stringify(next)`
// **byte for byte**, not just deep equality. Key order is therefore a first-class citizen of this module, see {@link canonicalWorkflowRun}.

import type {
  ConversationDelta,
  WorkflowRunEntryRef,
  WorkflowRunHeaderKey,
  WorkflowRunRemovedDelta,
  WorkflowRunUpdatedDelta,
} from "./delta.js";
import {
  WORKFLOW_RUNS_LIMITS,
  workflowRunSchema,
  type WorkflowRunActor,
  type WorkflowRunNode,
  type WorkflowRunState,
  type WorkflowRunsState,
} from "./workflow-runs.js";

/**
 * The **canonical key order** of the run object = the declaration order of `workflowRunSchema`.
 *
 * The one link in byte-for-byte identity that is not guaranteed by "values being equal" is key order: the reducer advances state with `{...run, newKey: v}`,
 * so newly appearing optional keys (reports / phases / concurrency...) are tacked onto the tail of the object in **arrival order**, while when apply
 * rebuilds the run it has no such history. Each side reorders once by this table and the order lines up: this is also why the reducer's
 * exit likewise has to go through this function (that makes one place, not two).
 *
 * Derived from the schema rather than hand-copied: a hand-copied run field table once caused an incident (see the header comment of delta.ts).
 */
const WORKFLOW_RUN_KEYS = Object.keys(workflowRunSchema.shape) as (keyof WorkflowRunState)[];
const WORKFLOW_RUN_KEY_SET: ReadonlySet<string> = new Set<string>(WORKFLOW_RUN_KEYS);

/** header = run minus the two tables incrementally synced by (siteId, ordinal). The order is still schema declaration order. */
export const WORKFLOW_RUN_HEADER_KEYS: readonly WorkflowRunHeaderKey[] = WORKFLOW_RUN_KEYS.filter(
  (key): key is WorkflowRunHeaderKey => key !== "actors" && key !== "nodes",
);

/**
 * The **required** keys in the header, likewise derived from the schema (`safeParse(undefined)` passing = may be omitted).
 * It is used in only one place: to judge whether the header of a `workflowRun.updated` is qualified to let an unknown run be **born**.
 */
const runShape = workflowRunSchema.shape as unknown as Record<
  string,
  { safeParse: (value: unknown) => { success: boolean } }
>;
const WORKFLOW_RUN_REQUIRED_HEADER_KEYS: readonly WorkflowRunHeaderKey[] =
  WORKFLOW_RUN_HEADER_KEYS.filter((key) => !runShape[key]!.safeParse(undefined).success);

/** The dedup key of the two instance tables. The reason for the `\\0` separator is word for word the same as the reducer's derived actor state: ("a",12) and ("a1",2) must not collide. */
export function workflowRunEntryKey(entry: { siteId: string; ordinal: number }): string {
  return `${entry.siteId}\0${entry.ordinal}`;
}

/**
 * Rebuild a run object in canonical key order (a shallow rebuild: nested values are carried over by reference as is, since they come from the same fact anyway).
 *
 * Keys with `undefined` values are treated as absent, aligned with the semantics of `JSON.stringify`: on the protocol wire there are only the two states "key present" and
 * "key absent", with no third. Keys outside the schema are tacked on the tail in original order: this module is not qualified to drop data on behalf of the caller.
 */
export function canonicalWorkflowRun(run: WorkflowRunState): WorkflowRunState {
  const source = run as unknown as Record<string, unknown>;
  const canonical: Record<string, unknown> = {};
  for (const key of WORKFLOW_RUN_KEYS) {
    const value = source[key];
    if (value !== undefined) canonical[key] = value;
  }
  for (const key of Object.keys(source)) {
    if (WORKFLOW_RUN_KEY_SET.has(key)) continue;
    const value = source[key];
    if (value !== undefined) canonical[key] = value;
  }
  return canonical as unknown as WorkflowRunState;
}

/**
 * Structural equality of JSON values. The reducer's idempotence criterion (originally a `JSON.stringify` comparison of the whole run, O(N) bytes
 * per event) and the diff's "did this key/entry change" share this one, so the two criteria no longer say different things.
 *
 * It differs from `JSON.stringify` in only two places, both **more** accurate: key order does not take part in the judgment; keys with `undefined` values
 * are equivalent to absent (stringify also drops them).
 */
export function jsonValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonValueEqual(item, b[index]));
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let present = 0;
  for (const key of Object.keys(left)) {
    const value = left[key];
    if (value === undefined) continue;
    present += 1;
    if (!jsonValueEqual(value, right[key])) return false;
  }
  let expected = 0;
  for (const key of Object.keys(right)) if (right[key] !== undefined) expected += 1;
  return present === expected;
}

/** The reducer's idempotence criterion: after the same event is replayed, if the content has not changed, no delta is produced and the revision is not raised. */
export function workflowRunUnchanged(previous: WorkflowRunState, next: WorkflowRunState): boolean {
  return jsonValueEqual(previous, next);
}

/**
 * Whether a header is qualified to let an **unknown run be born**: not one required key missing.
 *
 * Only the "birth" branch of diff builds a complete header: in the increments of an existing run `runId` never changes and so is never in the
 * patch, so several merged increments (coalesce rule 6) also **cannot assemble** a complete header. This invariant is the pivot on which the
 * merge rule holds: merging does not turn two no-ops on an unknown run into a birth out of thin air.
 */
export function isCompleteWorkflowRunHeader(header: unknown): boolean {
  if (typeof header !== "object" || header === null) return false;
  const record = header as Record<string, unknown>;
  return WORKFLOW_RUN_REQUIRED_HEADER_KEYS.every((key) => record[key] !== undefined);
}

/**
 * The key-level increment between two workflowRuns states.
 *
 * There is only one fallback: when a structural change cannot be recognized (entries deleted or reordered, see item 1 at the file head) or "no op at all but
 * the revision moved", the whole key is re-sent as one `state.updated`. It is fully legal on the protocol (key-level whole replacement),
 * and in coalesce it is a barrier; the cost is only falling back to the byte count before the change.
 */
export function diffWorkflowRunsState(
  prior: WorkflowRunsState | undefined,
  next: WorkflowRunsState,
): ConversationDelta[] {
  const priorRuns = prior?.runs ?? [];
  const nextIds = new Set(next.runs.map((run) => run.runId));
  const ops: ConversationDelta[] = [];
  // Evictions are sent first, in prior order: the client first takes off the runs that left, and the remaining increments all act on the live table.
  for (const run of priorRuns) {
    if (nextIds.has(run.runId)) continue;
    ops.push({ op: "workflowRun.removed", runId: run.runId, revision: next.revision });
  }
  const priorById = new Map(priorRuns.map((run) => [run.runId, run]));
  for (const run of next.runs) {
    const before = priorById.get(run.runId);
    if (before === run) continue;
    const op = diffWorkflowRun(before, run, next.revision);
    if (op === null) return [{ op: "state.updated", patch: { workflowRuns: next } }];
    if (op !== undefined) ops.push(op);
  }
  // Not one op but the revision changed: the container version has no carrier of its own, so the whole key can only be re-sent.
  // The reducer does not produce this input (it returns null when nothing changed), so this is not reached in production.
  if (ops.length === 0 && (prior?.revision ?? -1) !== next.revision) {
    return [{ op: "state.updated", patch: { workflowRuns: next } }];
  }
  return ops;
}

/** The increment of a single run: `undefined` = no change, `null` = an unrecognizable structural change (re-send the whole key). */
function diffWorkflowRun(
  before: WorkflowRunState | undefined,
  run: WorkflowRunState,
  revision: number,
): WorkflowRunUpdatedDelta | undefined | null {
  const source = run as unknown as Record<string, unknown>;
  // key is a union of header keys, and when writing back key by key TS narrows the value to never; here it is assembled as a record and given its type at the exit.
  const patch: Record<string, unknown> = {};
  const cleared: WorkflowRunHeaderKey[] = [];
  if (before === undefined) {
    // Birth: the whole header (including runId, by which the client judges whether this op is qualified to build the table) + all entries.
    for (const key of WORKFLOW_RUN_HEADER_KEYS) {
      const value = source[key];
      if (value !== undefined) patch[key] = value;
    }
    return {
      op: "workflowRun.updated",
      runId: run.runId,
      revision,
      run: patch as WorkflowRunUpdatedDelta["run"],
      ...(run.actors.length > 0 ? { actors: [...run.actors] } : {}),
      ...(run.nodes.length > 0 ? { nodes: [...run.nodes] } : {}),
    };
  }
  const previous = before as unknown as Record<string, unknown>;
  for (const key of WORKFLOW_RUN_HEADER_KEYS) {
    const left = previous[key];
    const right = source[key];
    if (left === right) continue;
    if (right === undefined) {
      cleared.push(key);
      continue;
    }
    if (left !== undefined && jsonValueEqual(left, right)) continue;
    patch[key] = right;
  }
  const actors = diffWorkflowRunEntries(before.actors, run.actors);
  const nodes = diffWorkflowRunEntries(before.nodes, run.nodes);
  if (actors === null || nodes === null) return null;
  const changedHeader = Object.keys(patch).length > 0 || cleared.length > 0;
  if (!changedHeader && actors === undefined && nodes === undefined) return undefined;
  // Key order = application order (header -> delete -> upsert): when the same key is deleted then added it lands at the tail of the table, consistent with applying
  // two ops in sequence.
  return {
    op: "workflowRun.updated",
    runId: run.runId,
    revision,
    ...(Object.keys(patch).length > 0 ? { run: patch as WorkflowRunUpdatedDelta["run"] } : {}),
    ...(cleared.length > 0 ? { cleared } : {}),
    ...(actors?.removed.length ? { removedActors: actors.removed } : {}),
    ...(nodes?.removed.length ? { removedNodes: nodes.removed } : {}),
    ...(actors?.changed.length ? { actors: actors.changed } : {}),
    ...(nodes?.changed.length ? { nodes: nodes.changed } : {}),
  };
}

/** The change of one instance table in this step: entries that left (carrying identity only) + entries that changed (whole, in the order of next). */
interface EntryDiff<T> {
  removed: WorkflowRunEntryRef[];
  changed: T[];
}

/**
 * The change between two instance tables. `undefined` = no change, `null` = an unrecognizable structural change (re-send the whole key).
 *
 * The fast path compares by **index alignment**: the reducer's normal state is append and in-place update, and on this path unchanged entries cost only one
 * pointer comparison. The first misalignment (different identity at an index, or prior longer than next) means entries left: that is room-making
 * (workflow-runs-eviction.ts), so it falls back to the keyed path to work out "which left".
 *
 * The keyed path still requires **survivors to align by index**: order changes other than deletion cannot be expressed by this model (the protocol has no
 * entry-move syntax), and the whole key can only be re-sent.
 */
function diffWorkflowRunEntries<T extends { siteId: string; ordinal: number }>(
  before: readonly T[],
  after: readonly T[],
): EntryDiff<T> | undefined | null {
  if (before === after) return undefined;
  if (before.length <= after.length) {
    const changed: T[] = [];
    let aligned = true;
    for (let index = 0; index < after.length && aligned; index += 1) {
      const entry = after[index]!;
      const previous = before[index];
      if (previous === undefined) {
        changed.push(entry);
        continue;
      }
      if (previous === entry) continue;
      if (previous.siteId !== entry.siteId || previous.ordinal !== entry.ordinal) aligned = false;
      else if (!jsonValueEqual(previous, entry)) changed.push(entry);
    }
    if (aligned) return changed.length > 0 ? { removed: [], changed } : undefined;
  }
  return diffWorkflowRunEntriesByKey(before, after);
}

function diffWorkflowRunEntriesByKey<T extends { siteId: string; ordinal: number }>(
  before: readonly T[],
  after: readonly T[],
): EntryDiff<T> | undefined | null {
  const survives = new Set(after.map(workflowRunEntryKey));
  const removed: WorkflowRunEntryRef[] = [];
  const survivors: T[] = [];
  for (const entry of before) {
    if (survives.has(workflowRunEntryKey(entry))) survivors.push(entry);
    else removed.push({ siteId: entry.siteId, ordinal: entry.ordinal });
  }
  if (survivors.length > after.length) return null;
  const changed: T[] = [];
  for (let index = 0; index < after.length; index += 1) {
    const entry = after[index]!;
    const previous = survivors[index];
    if (previous === undefined) {
      changed.push(entry);
      continue;
    }
    // Survivors must still sit in the prefix of next in the original order, otherwise it is a reorder: fall back to re-sending the whole key.
    if (previous.siteId !== entry.siteId || previous.ordinal !== entry.ordinal) return null;
    if (previous === entry || jsonValueEqual(previous, entry)) continue;
    changed.push(entry);
  }
  if (removed.length === 0 && changed.length === 0) return undefined;
  return { removed, changed };
}

/**
 * The application of `workflowRun.updated`.
 *
 * The container revision takes the **max**: coalesce allows merging a later op into an earlier position (rule 6), so the last of the output sequence
 * does not necessarily carry the highest revision. The revision is monotonic by contract, and max makes the law "terminal states are byte for byte identical before and after merging"
 * independent of the op's position.
 *
 * Identity: unchanged runs and unchanged entries keep their references, while the changed run and the container are new objects: the GUI memoizes by exactly
 * these two levels of reference.
 */
export function applyWorkflowRunUpdated(
  state: WorkflowRunsState | undefined,
  delta: WorkflowRunUpdatedDelta,
): WorkflowRunsState {
  const runs = state?.runs ?? [];
  const revision = Math.max(state?.revision ?? 0, delta.revision);
  const index = runs.findIndex((run) => run.runId === delta.runId);
  if (index < 0) {
    // Unknown run + complete header = birth; unknown run + incomplete header = this op is not speaking about a fact the client holds,
    // and is treated as a no-op (the same ruling as row.upserted hitting an unloaded row), only letting the container revision catch up.
    if (!isCompleteWorkflowRunHeader(delta.run)) {
      return state !== undefined && state.revision === revision ? state : { revision, runs };
    }
    const born = canonicalWorkflowRun({
      ...(delta.run as Partial<WorkflowRunState>),
      actors: delta.actors === undefined ? [] : [...delta.actors],
      nodes: delta.nodes === undefined ? [] : [...delta.nodes],
    } as WorkflowRunState);
    return { revision, runs: [...runs, born] };
  }
  const existing = runs[index]!;
  const merged: Record<string, unknown> = { ...existing, ...delta.run };
  // "Zero entries -> key absent" is a protocol convention of several keys, so an increment must be able to say "this key is gone".
  for (const key of delta.cleared ?? []) delete merged[key];
  // Application order: header -> delete -> upsert. When the same key is deleted then added within one op it lands at the tail of the table, consistent with applying
  // two ops in sequence; the other way round (add then delete) would take off an entry that has just come back.
  const actors = removeWorkflowRunEntries(existing.actors, delta.removedActors);
  const nodes = removeWorkflowRunEntries(existing.nodes, delta.removedNodes);
  if (actors !== existing.actors) merged.actors = actors;
  if (nodes !== existing.nodes) merged.nodes = nodes;
  if (delta.actors !== undefined && delta.actors.length > 0) {
    merged.actors = upsertWorkflowRunEntries(actors, delta.actors);
  }
  if (delta.nodes !== undefined && delta.nodes.length > 0) {
    merged.nodes = upsertWorkflowRunEntries(nodes, delta.nodes);
  }
  const next = [...runs];
  next[index] = canonicalWorkflowRun(merged as unknown as WorkflowRunState);
  return { revision, runs: next };
}

/** The application of `workflowRun.removed`: take this run off. An unknown runId only lets the revision catch up. */
export function applyWorkflowRunRemoved(
  state: WorkflowRunsState | undefined,
  delta: WorkflowRunRemovedDelta,
): WorkflowRunsState {
  const runs = state?.runs ?? [];
  const revision = Math.max(state?.revision ?? 0, delta.revision);
  const remaining = runs.filter((run) => run.runId !== delta.runId);
  if (remaining.length === runs.length) {
    return state !== undefined && state.revision === revision ? state : { revision, runs };
  }
  return { revision, runs: remaining };
}

/**
 * Take off entries by (siteId, ordinal); when none hit, return the **same array** (tables not mentioned must keep their reference).
 * A key that does not hit is a clearly defined no-op: merging took the union of the deletions of two ops, and some of them
 * never reached this client at all.
 */
function removeWorkflowRunEntries<T extends { siteId: string; ordinal: number }>(
  current: readonly T[],
  removed: readonly { siteId: string; ordinal: number }[] | undefined,
): T[] {
  if (removed === undefined || removed.length === 0) return current as T[];
  const dropped = new Set(removed.map(workflowRunEntryKey));
  const next = current.filter((entry) => !dropped.has(workflowRunEntryKey(entry)));
  return next.length === current.length ? (current as T[]) : next;
}

/**
 * Upsert by (siteId, ordinal): an existing key is replaced in place, and a new key is appended to the tail.
 *
 * The client **never** applies any upper bound (maxNodes / maxActors / maxRuns): only the producer is qualified to evict, and
 * eviction must be announced (`workflowRun.removed` / `removedActors` / `removedNodes`). A client trimming on its own
 * would only make the two sides quietly fork.
 */
function upsertWorkflowRunEntries<T extends { siteId: string; ordinal: number }>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const next = [...current];
  const indexByKey = new Map<string, number>();
  next.forEach((entry, index) => indexByKey.set(workflowRunEntryKey(entry), index));
  for (const entry of incoming) {
    const key = workflowRunEntryKey(entry);
    const index = indexByKey.get(key);
    if (index === undefined) {
      indexByKey.set(key, next.length);
      next.push(entry);
      continue;
    }
    next[index] = entry;
  }
  return next;
}

/**
 * Are all four entry tables of a `workflowRun.updated` within the on-wire bound.
 *
 * What can really exceed the bound is the **two deletion tables**. The merged upsert tables are bounded themselves: by the merge rule, keys upserted by the earlier one
 * that were deleted by the later one have already been removed, so every remaining key is still in the table after this op is applied, and the table itself <= the bound.
 * The deletion tables have no such guard: merging cannot tell "a key just born in the window and then evicted" from "a key the client has long held",
 * and every eviction yields a seat, so in a wide enough flush window the distinct keys deleted can exceed 1024.
 * Before eviction this was impossible: the table only grew and never shrank, and the distinct keys touched within one generation were at most as many as the table bound.
 *
 * A payload over the bound does not get one key stripped: it makes the whole patch fail to parse, the whole frame be dropped, and that subscription go silent from then on
 * (the shape of the incident recorded in workflow-runs.ts), while the publisher's two fallbacks (500 ops / 1 MiB) do not ring at
 * this magnitude. All four tables are checked because this gate is cheap, and should not depend on the argument above holding forever.
 *
 * Merging is an **optimization**, so refusing to merge is always safe: the two ops are each within bounds, and the terminal state delivered one by one differs by not a single byte.
 */
export function workflowRunUpdateWithinWireBounds(
  delta: WorkflowRunUpdatedDelta,
  limits: WorkflowRunWireBounds = WORKFLOW_RUNS_LIMITS,
): boolean {
  return (
    (delta.actors?.length ?? 0) <= limits.maxActors &&
    (delta.removedActors?.length ?? 0) <= limits.maxActors &&
    (delta.nodes?.length ?? 0) <= limits.maxNodes &&
    (delta.removedNodes?.length ?? 0) <= limits.maxNodes
  );
}

/**
 * The on-wire bound of the entry tables. An injection point left only for tests (the default is {@link WORKFLOW_RUNS_LIMITS}): the real bound is 1024,
 * and the path "merge refused" is reached only under a small bound, and the property tests need it to really be reached.
 */
export interface WorkflowRunWireBounds {
  readonly maxActors: number;
  readonly maxNodes: number;
}

/** Merge two `workflowRun.updated` of the same run (the payload part of coalesce rule 6; the rule itself is in coalesce.ts). */
export function mergeWorkflowRunUpdates(
  earlier: WorkflowRunUpdatedDelta,
  later: WorkflowRunUpdatedDelta,
): WorkflowRunUpdatedDelta {
  const run: Record<string, unknown> = { ...earlier.run, ...later.run };
  // Header keys and `cleared` are opposites, and must cancel each other when merging: a key set later is no longer "cleared",
  // and a key cleared later no longer has a value. Keeping only half would make apply write then delete (or delete then write), with the result depending on key order.
  const laterCleared = new Set<string>(later.cleared ?? []);
  for (const key of laterCleared) delete run[key];
  const cleared: WorkflowRunHeaderKey[] = [];
  for (const key of earlier.cleared ?? []) {
    if (run[key] === undefined && !cleared.includes(key)) cleared.push(key);
  }
  for (const key of later.cleared ?? []) {
    if (!cleared.includes(key)) cleared.push(key);
  }
  const removedActors = mergeRemovedRefs(earlier.removedActors, later.removedActors);
  const removedNodes = mergeRemovedRefs(earlier.removedNodes, later.removedNodes);
  const actors = mergeEntryLists<WorkflowRunActor>(
    earlier.actors,
    later.actors,
    later.removedActors,
  );
  const nodes = mergeEntryLists<WorkflowRunNode>(earlier.nodes, later.nodes, later.removedNodes);
  return {
    op: "workflowRun.updated",
    runId: later.runId,
    // Take the highest water mark: the merged op sits at the earlier position, and relies on apply's max to keep the container version at the highest revision.
    revision: Math.max(earlier.revision, later.revision),
    ...(Object.keys(run).length > 0 ? { run: run as WorkflowRunUpdatedDelta["run"] } : {}),
    ...(cleared.length > 0 ? { cleared } : {}),
    ...(removedActors === undefined ? {} : { removedActors }),
    ...(removedNodes === undefined ? {} : { removedNodes }),
    ...(actors === undefined ? {} : { actors }),
    ...(nodes === undefined ? {} : { nodes }),
  };
}

/** The deletions of both sides take the union, deduped by first appearance (deletion filters by key, so order does not affect the result, only the bytes). */
function mergeRemovedRefs(
  earlier: readonly WorkflowRunEntryRef[] | undefined,
  later: readonly WorkflowRunEntryRef[] | undefined,
): WorkflowRunEntryRef[] | undefined {
  if (earlier === undefined && later === undefined) return undefined;
  const merged: WorkflowRunEntryRef[] = [];
  const seen = new Set<string>();
  for (const ref of [...(earlier ?? []), ...(later ?? [])]) {
    const key = workflowRunEntryKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(ref);
  }
  return merged.length > 0 ? merged : undefined;
}

/**
 * Entry tables: by key the later one overrides, and by first appearance the order is kept; when neither side has entries return undefined (the key is not built).
 *
 * **Every key upserted by the earlier one that was deleted by the later one is removed**: applied in sequence it entered the table first and was then taken away by the later one, so the merged
 * op should not have it at all. If the later one adds the same key back, it appears only once in the later one's table, and so lands at the tail
 * : which is exactly the position that sequential application gives.
 */
function mergeEntryLists<T extends { siteId: string; ordinal: number }>(
  earlier: readonly T[] | undefined,
  later: readonly T[] | undefined,
  laterRemoved: readonly WorkflowRunEntryRef[] | undefined,
): T[] | undefined {
  if (earlier === undefined && later === undefined) return undefined;
  const dropped = new Set((laterRemoved ?? []).map(workflowRunEntryKey));
  const kept =
    dropped.size === 0
      ? (earlier ?? [])
      : (earlier ?? []).filter((entry) => !dropped.has(workflowRunEntryKey(entry)));
  const merged = upsertWorkflowRunEntries(kept, later ?? []);
  return merged.length > 0 ? merged : undefined;
}
