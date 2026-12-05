/**
 * engine.ts hit the oxlint max-lines limit (400 lines), so the **user-facing artifact** (`artifact.*`)
 * publish / declare / admission / settlement / resume-restore split into this file; the public surface is still exported from engine.ts.
 *
 * Note on terminology: everything below means **user-facing artifacts** (the output the script publishes for the user to see), not RunSettlement.artifact.
 * Free functions read and write engine state through the {@link EngineState} seam; the same-named methods on WorkflowEngine are thin delegates.
 */

import { canonicalJson, inputHash } from "./hash.js";
import { ARTIFACT_CAPS } from "../facade/artifact-caps.js";
import {
  isArtifactPresetOp,
  type ArtifactContentOp,
  type ArtifactPresetOp,
} from "../facade/registry.js";
import { heldResolution } from "./replay-order.js";
import {
  primaryArtifactId,
  primaryConflict,
  primaryConflictMessage,
} from "./engine-artifacts-primary.js";
import { validateArtifactSpec } from "./artifact-spec.js";
import { hashMismatch } from "./hash-mismatch.js";
import type { EngineState } from "./engine-state.js";
import type {
  ArtifactPublishRequest,
  ArtifactRef,
  ArtifactVersionRecord,
  InstanceRef,
} from "./types.js";
import { refToString, WorkflowError } from "./types.js";

/**
 * Publishes a **content artifact** (`artifact.file` / `artifact.markdown`). Effect family: the driver copies bytes into the
 * store, success resolves the {@link ArtifactRef}, failure **rejects catchably** - the script gating idiom is
 * `try { await artifact.file(...) } catch { ... }` (the catch branch can let the subagent write it up).
 *
 * Order:
 * 1. `nextOrdinal` -> journal hit? A hit short-circuits: compare inputHash, a success record returns its ArtifactRef,
 *    **a failure record re-rejects as recorded** (resume is crash recovery, not re-verification: a failed publish is still
 *    that same failure after recovery; rerunning it would walk the script catch branch down two different paths). A hit never **re-emits events** (same as report).
 * 2. A miss: kind attribution -> id-count cap -> version-count cap, all three node-level rejections (there is a promise to reject).
 * 3. The version number is computed **before** dispatch and passed to the driver (the store toolCallId carries it, one byte copy per version).
 * 4. `putNode(running)` -> driver -> success `putNode(completed)` + `artifact-published`;
 *    failure `putNode(failed)` + `artifact-failed` -> reject.
 *
 * Neither path **emits any node lifecycle event** (node-queued / dispatched / settled): an artifact site is not a node in either
 * graph, and a node-settled landing on such a site would be reduced by the projection into `nodes[]`, appearing in the run panel
 * as an unexplainable unknown node.
 */
export function publishContentArtifact(
  state: EngineState,
  siteId: string,
  op: ArtifactContentOp,
  args: unknown[],
): Promise<ArtifactRef> {
  if (state.isRunSettled()) return Promise.reject(state.runError());
  const ordinal = state.nextOrdinal(siteId);
  const instance: InstanceRef = { siteId, ordinal };

  const id = args[0];
  const payload = args[1];
  // Runtime guardrails for the argument shape (the compile-time literal-id diagnostic and the facade types are the main gate): a non-string
  // reaching here can only mean something bypassed compilation. DriverError rather than some Artifact* code - keep those codes meaning only
  // their own one thing each (the same code-choice argument as probeReportItem on "item is not JSON").
  //
  // These two **persist no journal row, emit no event**, unlike every failure path below. The reason is that they are **deterministic**:
  // the verdict depends only on args, with no driver round trip, so resume rerunning the same call necessarily gets the same rejection and
  // needs no record row pinning it down (the "settled failure persists" requirement targets ones the driver executed,
  // which might not fail again next time). Besides, there is no id here to write into `artifact_id` or an event - inventing one
  // would only make a reader believe such an artifact truly exists.
  if (typeof id !== "string" || id === "") {
    return Promise.reject(
      new WorkflowError(
        "DriverError",
        `artifact.${op}: id must be a non-empty string (at ${refToString(instance)}).`,
      ),
    );
  }
  if (typeof payload !== "string") {
    return Promise.reject(
      new WorkflowError(
        "DriverError",
        op === "file"
          ? `artifact.file: path must be a string (at ${refToString(instance)}).`
          : `artifact.markdown: content must be a string (at ${refToString(instance)}).`,
      ),
    );
  }
  // `opts.primary` is read by the **engine**: the driver passes
  // unrecognized opts keys straight through, and "at most one primary per run" is a run-level fact only the engine knows. A non-boolean belongs with the two
  // deterministic guardrails above - no row persisted, no event emitted.
  const primaryOption = (args[2] as { primary?: unknown } | undefined)?.primary;
  if (primaryOption !== undefined && typeof primaryOption !== "boolean") {
    return Promise.reject(
      new WorkflowError(
        "DriverError",
        `artifact.${op}: opts.primary must be a boolean (at ${refToString(instance)}).`,
      ),
    );
  }
  const hash = inputHash({ args, id, op });

  const recorded = state.journal.getNode(state.runId, siteId, ordinal);
  if (recorded !== undefined) {
    if (recorded.inputHash !== hash) {
      const err = hashMismatch(instance, recorded.inputHash, hash);
      state.failRun(err);
      return Promise.reject(err);
    }
    // Same rule as ask / world hits: the release point passes the replay order gate (docs/execution-engine.md
    // "Replaying the settle order"). A publish is an effect and the script awaits it, so it is also a release point that can decide
    // the order of later continuations; a preset declaration is synchronous void, never walks this path, and never occupies the gate.
    if (recorded.status === "completed") {
      const record = recorded.result as ArtifactVersionRecord;
      return heldResolution(state.holdForReplay, instance, () => ({
        id: record.id,
        version: record.version,
      }));
    }
    if (recorded.status === "failed") {
      return heldResolution(state.holdForReplay, instance, () => {
        throw WorkflowError.fromJSON(recorded.error!);
      });
    }
    // status === "running": crashed mid-execution, falling through to re-run live below (the byte copy is idempotent,
    // and the version number derives from **completed row count**, so a rerun skips no number).
  }

  // Stickiness: if this id is already primary, this version is too, whether or not `primary` was written again this time.
  const idState = state.artifacts.get(id);
  const primary = primaryOption === true || idState?.primary === true;
  const admission = admitArtifact(state, id, op, primary);
  if (admission !== undefined) {
    return Promise.reject(settleArtifactFailure(state, instance, hash, { id, op }, admission));
  }

  const version = (idState?.versions ?? 0) + 1;
  const publish = state.driver.executeArtifactPublish;
  if (publish === undefined) {
    // The assembly has no driver-side publish capability (pure replay / a fake with no store attached). **A loud named failure**,
    // not a silent degradation into "published an empty artifact" - the script sees it, and the node persists as failed.
    return Promise.reject(
      settleArtifactFailure(
        state,
        instance,
        hash,
        { id, op },
        new WorkflowError(
          "ArtifactStoreUnavailable",
          `Cannot publish "${id}": this host has no artifact store (at ${refToString(instance)}).`,
        ),
      ),
    );
  }

  state.journal.putNode({
    runId: state.runId,
    siteId,
    ordinal,
    kind: "artifact",
    inputHash: hash,
    status: "running",
    artifactId: id,
  });

  const request: ArtifactPublishRequest = {
    runId: state.runId,
    siteId,
    ordinal,
    op,
    id,
    version,
    ...(op === "file" ? { path: payload } : { content: payload }),
    ...(args[2] === undefined ? {} : { opts: args[2] }),
  };
  return publish.call(state.driver, request).then(
    (record) => settleArtifactPublish(state, instance, hash, { id, op, version, primary }, record),
    (cause: unknown) => {
      const err =
        cause instanceof WorkflowError
          ? cause
          : new WorkflowError("DriverError", `Artifact publish failed: ${op} "${id}".`, {
              cause,
            });
      throw settleArtifactFailure(state, instance, hash, { id, op }, err);
    },
  );
}

/**
 * Declares a **preset artifact** (`artifact.chart` / `table` / `metrics` / `board`). Declaration family: synchronous,
 * no return value, **no driver** - a declaration has nothing to wait for.
 *
 * Order: `nextOrdinal` -> a hit returns immediately -> spec-shape validation
 * -> an existing declaration under the same id? Same canonical => idempotent no-op (no new row, no event); different => failRun
 * -> caps -> `putNode(completed)` + `artifact-published`.
 *
 * All three failures (illegal spec / different spec under the same id / over the cap) are failRun rather than rejections: a void return has no rejection
 * channel, the same argument as the two `report` caps.
 */
export function declarePresetArtifact(
  state: EngineState,
  siteId: string,
  op: ArtifactPresetOp,
  args: unknown[],
): void {
  if (state.isRunSettled()) return; // Same as report / log
  const ordinal = state.nextOrdinal(siteId);
  const instance: InstanceRef = { siteId, ordinal };

  const id = args[0];
  if (typeof id !== "string" || id === "") {
    state.failRun(
      new WorkflowError(
        "DriverError",
        `artifact.${op}: id must be a non-empty string (at ${refToString(instance)}).`,
      ),
    );
    return;
  }
  const spec = args[1];
  const hash = inputHash({ args, id, op });

  const recorded = state.journal.getNode(state.runId, siteId, ordinal);
  if (recorded !== undefined) {
    if (recorded.inputHash !== hash) {
      state.failRun(hashMismatch(instance, recorded.inputHash, hash));
      return;
    }
    return; // replay dedup: silently skip (same as report)
  }

  const problem = validateArtifactSpec(op, spec);
  if (problem !== undefined) {
    state.failRun(
      new WorkflowError(
        "ArtifactSpecInvalid",
        `Artifact "${id}" has an invalid spec (at ${refToString(instance)}): ${problem}`,
      ),
    );
    return;
  }

  const canonical = canonicalJson(spec);
  const idState = state.artifacts.get(id);
  if (idState !== undefined) {
    if (idState.kind !== op) {
      state.failRun(
        new WorkflowError(
          "ArtifactKindMismatch",
          `Artifact id "${id}" is already a ${idState.kind} and cannot be declared as a ${op} ` +
            `(at ${refToString(instance)}). An id belongs to one artifact kind for the whole run; ` +
            `use a different id.`,
        ),
      );
      return;
    }
    if (idState.spec === canonical) return; // idempotent no-op: no new row, no event
    state.failRun(
      new WorkflowError(
        "ArtifactRedeclared",
        `Artifact "${id}" was already declared with a different spec (at ${refToString(instance)}). ` +
          `The spec for one id must stay identical (an identical re-declaration is a no-op); ` +
          `declare it once at the top of the script.`,
      ),
    );
    return;
  }
  // `primary` goes into the canonical spec, so changing the flag under the same id is ArtifactRedeclared (already rejected above); what remains here is a
  // **new** id wanting to be primary while another id already is - the preset family has no rejection channel, so failRun.
  const wantsPrimary = (spec as { primary?: unknown }).primary === true;
  const holder = wantsPrimary ? primaryArtifactId(state) : undefined;
  if (holder !== undefined && holder !== id) {
    state.failRun(
      new WorkflowError(
        "ArtifactPrimaryConflict",
        primaryConflictMessage(id, holder, `declare "${id}" without primary`, instance),
      ),
    );
    return;
  }
  if (state.artifacts.size >= ARTIFACT_CAPS.maxArtifactsPerRun) {
    state.failRun(
      new WorkflowError(
        "ArtifactCapExceeded",
        `Cannot declare "${id}": this run already has ${ARTIFACT_CAPS.maxArtifactsPerRun} artifact ` +
          `ids, the maximum. Reuse an existing id or publish fewer artifacts.`,
      ),
    );
    return;
  }

  // A declaration is **one write** (same as report): no driver call between admission and settlement, nothing can fail in between.
  const record = presetRecord(id, op, spec);
  state.artifacts.set(id, {
    kind: op,
    spec: canonical,
    versions: 1,
    ...(wantsPrimary ? { primary: true as const } : {}),
  });
  state.journal.putNode({
    runId: state.runId,
    siteId,
    ordinal,
    kind: "artifact",
    inputHash: hash,
    status: "completed",
    result: record,
    artifactId: id,
  });
  state.record({ type: "artifact-published", instance, artifact: record });
}

/**
 * Admission of a content artifact: kind attribution -> id-count cap -> version-count cap. Returns the rejection reason; `undefined` means pass.
 *
 * All three are **node-level** rejections (content members have a promise to reject), in contrast to the same-named three in the preset family -
 * that family can only failRun. The same fact, two channels; the difference is the return type, not severity.
 */
function admitArtifact(
  state: EngineState,
  id: string,
  op: ArtifactContentOp,
  primary: boolean,
): WorkflowError | undefined {
  const idState = state.artifacts.get(id);
  if (idState !== undefined && idState.kind !== op) {
    return new WorkflowError(
      "ArtifactKindMismatch",
      `Artifact id "${id}" is already a ${idState.kind} and cannot be published as a ${op}. An id ` +
        `belongs to one artifact kind for the whole run (publishing the same id again creates a ` +
        `new version, and a version cannot change what it is); use a different id.`,
    );
  }
  // The primary conflict ranks before the caps: an id wanting to be the deliverable gets rejected with "there is already a deliverable", not "full".
  const holder = primaryConflict(state, id, primary);
  if (holder !== undefined) {
    return new WorkflowError(
      "ArtifactPrimaryConflict",
      primaryConflictMessage(id, holder, `publish "${id}" without primary`, undefined),
    );
  }
  if (idState === undefined && state.artifacts.size >= ARTIFACT_CAPS.maxArtifactsPerRun) {
    return new WorkflowError(
      "ArtifactCapExceeded",
      `Cannot publish "${id}": this run already has ${ARTIFACT_CAPS.maxArtifactsPerRun} artifact ` +
        `ids, the maximum. Publish a new version of an existing id instead.`,
    );
  }
  if (idState !== undefined && idState.versions >= ARTIFACT_CAPS.maxVersionsPerArtifact) {
    return new WorkflowError(
      "ArtifactVersionCapExceeded",
      `Artifact "${id}" already has ${idState.versions} versions, the maximum of ` +
        `${ARTIFACT_CAPS.maxVersionsPerArtifact}. Publish the final content in fewer versions.`,
    );
  }
  return undefined;
}

/**
 * A content-artifact publish succeeded: persist the completed row + ledger + emit `artifact-published`, return the ref the script wants.
 *
 * Identity (id / kind / version number) always takes **the engine own computed copy** (`issued`), not the same-named fields
 * on the record the driver returned: the version number is derived from the journal and issued by the engine; routing it through the driver and reading it back
 * would only add one more place that can disagree. The driver record owns what it truly owns - uri / bytes /
 * contentType / sourcePath - persisted into the journal verbatim, whole.
 */
function settleArtifactPublish(
  state: EngineState,
  instance: InstanceRef,
  hash: string,
  issued: { id: string; op: ArtifactContentOp; version: number; primary: boolean },
  record: ArtifactVersionRecord,
): ArtifactRef {
  if (state.isRunSettled()) throw state.runError();
  // A driver round trip sits between admission and settlement: two concurrent primary publishes can both pass admission. Check once more at settlement,
  // and the loser walks the failure path - a failed row claims no flag, so the journal can never hold two completed primaries.
  const holder = primaryConflict(state, issued.id, issued.primary);
  if (holder !== undefined) {
    throw settleArtifactFailure(
      state,
      instance,
      hash,
      issued,
      new WorkflowError(
        "ArtifactPrimaryConflict",
        primaryConflictMessage(issued.id, holder, `publish "${issued.id}" without primary`, instance),
      ),
    );
  }
  // The engine stamps the flag: the driver record only owns what it truly owns (uri / bytes / contentType / sourcePath).
  const stored: ArtifactVersionRecord = issued.primary ? { ...record, primary: true } : record;
  state.journal.putNode({
    runId: state.runId,
    siteId: instance.siteId,
    ordinal: instance.ordinal,
    kind: "artifact",
    inputHash: hash,
    status: "completed",
    result: stored,
    artifactId: issued.id,
  });
  state.artifacts.set(issued.id, {
    kind: issued.op,
    versions: issued.version,
    ...(issued.primary ? { primary: true as const } : {}),
  });
  state.record({ type: "artifact-published", instance, artifact: stored });
  return { id: issued.id, version: issued.version };
}

/**
 * A content-artifact publish failed: persist the failed row + emit `artifact-failed`, return the error to throw.
 *
 * Persisting is the standing requirement of replay soundness (a settled failure must be in the journal); otherwise resume would rerun a
 * failure the script already caught - exactly what "resume is crash recovery, not re-verification" guards against.
 *
 * A node-settled reader
 * would reduce it into `nodes[]` and look the corresponding node up by site id in the graph, and an artifact site enters no graph - that would appear on the run
 * panel as an unexplainable unknown node. `artifact-failed` carries what rendering a failure card needs
 * (id / kind / structured error), without impersonating a step of work. The success side likewise only emits `artifact-published`.
 */
function settleArtifactFailure(
  state: EngineState,
  instance: InstanceRef,
  hash: string,
  issued: { id: string; op: ArtifactContentOp },
  error: WorkflowError,
): WorkflowError {
  const json = error.toJSON();
  state.journal.putNode({
    runId: state.runId,
    siteId: instance.siteId,
    ordinal: instance.ordinal,
    kind: "artifact",
    inputHash: hash,
    status: "failed",
    error: json,
    artifactId: issued.id,
  });
  state.record({
    type: "artifact-failed",
    instance,
    id: issued.id,
    op: issued.op,
    error: json,
  });
  return error;
}

/**
 * resume restore: merges one **completed** artifact record row of the journal into memory state.
 *
 * **Only a completed row claims an id**: a failed publish occupies no id, no kind, no version. This is not mere tidiness -
 * a failed row `result` is empty, its kind unrestorable; if the live side claimed while the resume side could not,
 * the same script would get two sets of cap ledgers before and after a crash. Kind conflicts are separately guarded by a compile-time diagnostic; this runtime one
 * (`ArtifactKindMismatch`) governs ids that truly published successfully.
 */
export function rememberArtifactRow(
  state: EngineState,
  id: string | undefined,
  result: unknown,
): void {
  if (id === undefined || id === "") return;
  const record = (result ?? undefined) as ArtifactVersionRecord | undefined;
  if (record?.kind === undefined) return;
  const existing = state.artifacts.get(id);
  const spec = record.spec === undefined ? existing?.spec : canonicalJson(record.spec);
  const primary = record.primary === true || existing?.primary === true;
  state.artifacts.set(id, {
    kind: record.kind,
    ...(spec === undefined ? {} : { spec }),
    versions: (existing?.versions ?? 0) + 1,
    ...(primary ? { primary: true as const } : {}),
  });
}

/** Whether this id has been declared a **preset** artifact (a legal target of a `report` tag). */
export function isDeclaredPreset(state: EngineState, id: string): boolean {
  const idState = state.artifacts.get(id);
  return idState !== undefined && isArtifactPresetOp(idState.kind);
}

/** The declared preset ids (lexicographic order) - only to write an `ArtifactUndeclared` message that can be acted on. */
export function declaredPresetIds(state: EngineState): string[] {
  return [...state.artifacts.entries()]
    .filter(([, idState]) => isArtifactPresetOp(idState.kind))
    .map(([id]) => id)
    .sort();
}

/**
 * The persisted record of a preset declaration. `title` / `description` are **lifted** out of the spec: card readers (the run side panel,
 * notifications, the hub) only get this record and should not parse a spec to show a title; the spec is still kept verbatim, the renderer wanting
 * the full shape. Version is always 1 - a declaration has no versions, it happens once.
 */
function presetRecord(id: string, op: ArtifactPresetOp, spec: unknown): ArtifactVersionRecord {
  const options = (spec ?? {}) as { title?: unknown; description?: unknown; primary?: unknown };
  return {
    id,
    kind: op,
    version: 1,
    ...(typeof options.title === "string" ? { title: options.title } : {}),
    ...(typeof options.description === "string" ? { description: options.description } : {}),
    spec,
    ...(options.primary === true ? { primary: true as const } : {}),
  };
}
