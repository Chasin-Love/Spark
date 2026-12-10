// ============================================================
// How birth facts are read: how the strings written by the script author land as an actor entry by the on-wire bounds
// ============================================================
// Split out of workflow-runs-reducer.ts (the max-lines gate of the main file), with the same precedent as -caps.ts / -eviction.ts /
// -started.ts, and the same discipline: pure functions, no clock, no I/O.
//
// These bounds are not a display budget but **safety bounds**. Names and phase names are both arbitrarily composed by the script author
// (`agent("reader-" + paths.join("+"))`, `phase("check " + file)`), while the CLI does not validate outbound frames and
// the renderer validates every frame strictly: on 2026-09-04 a 131-character subagent name made every frame of the parent session after that actor appeared
// (online / recovery / initial snapshot) rejected, and the subscription failed permanently with `fault.subscription.recoveryFailed`.
// So the producer trims by the schema bound, and the wire is always legal; the full value is still in the journal.

import { WORKFLOW_RUNS_LIMITS, type WorkflowRunActor } from "./workflow-runs.js";

/**
 * The minting of an actor entry. The two call sites must be **word for word the same shape**: `actor-created`, and the `node-dispatched`
 * carrying birth facts (the activation of workflow-runs-eviction.ts): the same subagent growing
 * two kinds of entry by arrival path would be two records that fail to match in a cold replay.
 *
 * `status` gets a placeholder value: the `withDerivedWorkflowActorStatuses` right after recomputes it from the nodes and the run's terminal state.
 */
export function workflowActorEntry(
  ref: { siteId: string; ordinal: number },
  name: unknown,
  phaseName: string | undefined,
  sessionId: string | undefined,
  model: unknown,
): WorkflowRunActor {
  const bounded = boundedActorName(nonEmptyString(name));
  const canonical = boundedActorModel(nonEmptyString(model));
  return {
    siteId: ref.siteId,
    ordinal: ref.ordinal,
    ...(bounded === undefined ? {} : { name: bounded }),
    ...(sessionId ? { sessionId } : {}),
    ...(phaseName === undefined ? {} : { phaseName }),
    ...(canonical === undefined ? {} : { model: canonical }),
    status: "waiting",
  };
}

/**
 * The on-wire bound of the subagent model: over the bound it is **dropped whole** and not truncated: a truncated canonical string is another (nonexistent) model,
 * and drawing it would be a false statement; absence merely falls back to the cell "runs on the run's subagent model".
 */
function boundedActorModel(model: string | undefined): string | undefined {
  return model === undefined || model.length > WORKFLOW_RUNS_LIMITS.maxSubagentModelLength
    ? undefined
    : model;
}

/** The on-wire bound of a subagent display name (see the subscription failure at the file head). */
export function boundedActorName(name: string | undefined): string | undefined {
  return name === undefined ? undefined : name.slice(0, WORKFLOW_RUNS_LIMITS.maxActorNameLength);
}

/**
 * The on-wire bound of an instance's birth phase name (docs/dynamic-workflow/presentation.md). Of the same family as {@link boundedActorName}
 * and for the same reason, but **cut directly, with no ellipsis**: this field is not text for humans but an association key,
 * and the UI's `phaseNameMatches` associates the truncated name back to the display phase exactly by prefix.
 */
export function boundedPhaseName(name: string | undefined): string | undefined {
  return name === undefined ? undefined : name.slice(0, WORKFLOW_RUNS_LIMITS.maxPhaseNameLength);
}

/**
 * The on-wire reading of a session id: a non-empty string within bounds is accepted as is, and everything else is treated as absent. **Not truncated**: for the same reason as the subagent model string,
 * a shortened id points to another session, and it is better not to recognize it.
 */
export function boundedSessionId(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text !== undefined && text.length <= WORKFLOW_RUNS_LIMITS.maxSessionIdLength
    ? text
    : undefined;
}

/** An empty string is treated as absent: on the protocol wire there are only the two states "key present" and "key absent". */
export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Isomorphic to the engine's `InstanceRef` / `ActorRef`: site id x ordinal. Missing either means it cannot be located, and null is returned. */
export function workflowInstanceRef(value: unknown): { siteId: string; ordinal: number } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const siteId = nonEmptyString(record.siteId);
  const ordinal = record.ordinal;
  if (siteId === undefined || typeof ordinal !== "number") return null;
  return { siteId, ordinal };
}
