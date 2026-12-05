// ============================================================
// The workflow-actor permission face (launching-session mode -> run record -> AgentRuntime mode)
// ============================================================
// See docs/dynamic-workflow/launch.md "Permissions inside a run".
//
// A sub-agent runs under the permission mode of the session that launched the run (plan is not carried over: a run always executes). When asking is needed, it asks the user through the parent-runtime-derived
// broker. The mode is fixed in the run-minting life and recorded into `run-launched`, and resume reads it back from the event - a session
// mode switch afterwards does not affect in-flight runs. An absent or unknown value means the strictest mode, build (a private copy, formerly YOLO): runs from before this feature and hosts without mode reading stay as they were.
// A sibling module of workflow-actor-tools.ts / workflow-actor-model.ts on the same seam, all unfolded by the driver-side
// runtime factory when building the AgentRuntime.

import type { CollaborationMode } from "@spark/contracts";
import { refToString, type ActorRef, type PersonaSpec } from "@spark/dynamic-workflow";

/** The sub-agent permission mode the run recorded: the session base permission mode, plan excluded. */
export type WorkflowSubagentPermissionMode = Exclude<CollaborationMode, "plan">;

/** The values the journal recognizes; the engine treats it as an opaque string, validated against this table on read-back. */
const RECORDABLE_MODES: ReadonlySet<string> = new Set<WorkflowSubagentPermissionMode>([
  "build",
  "edit",
  "yolo",
  "guarded",
  "auto",
]);
/** The sub-agent mode when nothing was recorded (decision 42): the strictest, build - never YOLO, because no record does not mean no risk. */
// Private copy (decision 42): no recorded mode means the STRICTEST mode, never yolo.
const UNRECORDED_MODE = "build" satisfies CollaborationMode;
/** The placeholder name in the interaction attribution when a persona has no name. */
const ANONYMOUS_ACTOR_NAME = "subagent";

/**
 * The launching-session mode -> the sub-agent permission mode the run records. `getMode()` gives the base mode (plan is an independent switch,
 * not in it); a leftover `plan` enum value is recorded as build, consistent with the fallback after ordinary sub-agents split plan out.
 */
export function workflowSubagentPermissionModeOf(
  sessionMode: CollaborationMode | undefined,
): WorkflowSubagentPermissionMode | undefined {
  if (sessionMode === undefined) return undefined;
  return sessionMode === "plan" ? "build" : sessionMode;
}

/**
 * The same mapping lands as an optional key on `run-launched` / RunLaunch: when the host reports no mode, the key is **absent** rather than
 * an undefined value (the same rule as the other ride-along fields of `run-launched`).
 */
export function workflowSubagentPermissionModeField(sessionMode: CollaborationMode | undefined): {
  subagentPermissionMode?: WorkflowSubagentPermissionMode;
} {
  const mode = workflowSubagentPermissionModeOf(sessionMode);
  return mode === undefined ? {} : { subagentPermissionMode: mode };
}

/**
 * The raw value in the journal -> the sub-agent permission mode. An unknown value (a mode written by a newer version, a corrupted event) reads as absent,
 * and absent means the strictest, build (decision 42): an old version never guesses the semantics of a mode it does not understand - it only retreats toward strictness.
 */
export function parseWorkflowSubagentPermissionMode(
  raw: unknown,
): WorkflowSubagentPermissionMode | undefined {
  return typeof raw === "string" && RECORDABLE_MODES.has(raw)
    ? (raw as WorkflowSubagentPermissionMode)
    : undefined;
}

/** The permission-face slice of AgentRuntimeConfig. */
interface WorkflowActorPermissionPolicy {
  mode: CollaborationMode;
}

/** The run-recorded mode -> the actor-runtime mode; absent means the strictest, build (decision 42). */
export function workflowActorPermissionPolicy(
  subagentPermissionMode: WorkflowSubagentPermissionMode | undefined,
): WorkflowActorPermissionPolicy {
  return { mode: subagentPermissionMode ?? UNRECORDED_MODE };
}

/**
 * The `description` on the interaction-request origin: `<persona name> (<siteId>@<ordinal>)`. The permission-window source badge
 * names from it which sub-agent is asking; multiple sub-agents of the same persona name are told apart by instance coordinates.
 */
export function workflowActorInteractionDescription(input: {
  actor: ActorRef;
  persona: Pick<PersonaSpec, "name">;
}): string {
  return `${input.persona.name ?? ANONYMOUS_ACTOR_NAME} (${refToString(input.actor)})`;
}
