// ============================================================
// The skill gate of the workflow authoring tools (docs/dynamic-workflow/authoring.md "The authoring surface").
// ============================================================
// 2026-09-21: the four authoring tools' (CreateWorkflow / AmendWorkflow / SaveWorkflow / EvalWorkflowSnippet)
// descriptions shrank to a few hundred tokens; the facade and writing rules moved into the `dynamic-workflows` skill. What is saved is roughly 19k tokens
// resent on every model request; the cost is the model may write a script without reading the skill. This gate makes "has read the skill" a
// precondition of submitting a script: without one successful `Skill(dynamic-workflows)` call in the session history, resolveInput refuses -
// a step earlier than hook and confirmation window, so the model gets back a business failure and the user never sees a confirmation window doomed to be void.
//
// The "has read" criterion is **the history the model can still see right now** (the runtime's messageHistory), not a session-level flag:
// after compaction squeezes the skill body out of context, that call is gone from the history too, the gate closes again, and the model must read it once more -
// exactly the same semantics as Edit requiring Read (after compact, readFileState keeps only the files backfilled to the model). When the probe is absent
// (a session without the Skill tool, a unit test constructing context directly) the gate does not apply: an unsatisfiable precondition must not be put in front of the model.

import { DYNAMIC_WORKFLOW_SKILL_NAME } from "@spark/contracts";
import type { ToolHandlerFailure, ToolInputResolutionContext } from "../types.js";

/**
 * The stable error code for "skill not loaded". Kept apart from the four tools' input-level 400: the caller must tell "arguments given wrong"
 * from "go read the skill first" without relying on text - the former fixes arguments, the latter adds one Skill call.
 */
export const WORKFLOW_SKILL_NOT_LOADED_CODE = 428;

/** The criterion when the gate is present; exported alone for the probe implementation and tests to reuse. */
export function isDynamicWorkflowSkillLoaded(context: ToolInputResolutionContext): boolean {
  return context.hasLoadedSkill?.(DYNAMIC_WORKFLOW_SKILL_NAME) ?? true;
}

/**
 * Refuses when the skill was never read. Returning `undefined` means pass: the skill is loaded, or this session has no probe (see the file header).
 *
 * @param toolName The tool named in the refusal copy, so the model knows which one to retry.
 */
export function requireDynamicWorkflowSkill(
  context: ToolInputResolutionContext,
  toolName: string,
): ToolHandlerFailure | undefined {
  if (isDynamicWorkflowSkillLoaded(context)) return undefined;
  return {
    result: false,
    errorCode: WORKFLOW_SKILL_NOT_LOADED_CODE,
    message: `${toolName} needs the \`${DYNAMIC_WORKFLOW_SKILL_NAME}\` skill loaded in this session before it accepts a script. Call the Skill tool with skill "${DYNAMIC_WORKFLOW_SKILL_NAME}" first — it carries the facade declarations the script is checked against, the authoring rules and this tool's full contract — then call ${toolName} again. Nothing was started.`,
  };
}

/** CreateWorkflow's exception: running a saved workflow by name is not writing a script; no skill needed. */
export function createWorkflowNeedsSkill(input: unknown): boolean {
  const fields = asRecord(input);
  if (fields === undefined) return true;
  const runsSavedOnly =
    fields.saved !== undefined && fields.script === undefined && fields.path === undefined;
  return !runsSavedOnly;
}

/** AmendWorkflow's exception: changing only settings (neither `path` nor `script`) reuses the predecessor's script; not writing a script. */
export function amendWorkflowNeedsSkill(input: unknown): boolean {
  const fields = asRecord(input);
  if (fields === undefined) return true;
  return fields.script !== undefined || fields.path !== undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
