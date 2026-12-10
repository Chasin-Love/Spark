// ============================================================
// Setting adjustments in the workflow confirmation-window answer -> inputAdjustments of the broker result
// ============================================================
// docs/dynamic-workflow/launch.md「Adjusting the settings in the window」。
//
// Split out of interaction-broker.ts (the max-lines gate): does exactly one thing - on the
// **approval** answers of CreateWorkflow / AmendWorkflow, read the v4 answer `content`, converge it by contract schema to those two fields, and hand it to the executor to apply.

import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  parseWorkflowSettingsAdjustment,
} from "@spark/contracts";
import type { V4InteractionAnswer } from "../zcode-protocol-v4/interaction-registry.js";

/**
 * Only the allow answers of those two tools are recognized. A refusal (including Refine) never carries adjustments: settings belong to the run Allow is about to start,
 * and a refusal starts nothing. Unrecognized keys are dropped, a wrongly shaped content voided wholesale - this is not a grant (the ceiling can only
 * be lowered, and the model re-resolves through the catalog); voiding only means running with the pre-confirmation-window arguments.
 */
export function withWorkflowSettingsAdjustment<T extends { decision: string }>(
  response: T,
  answer: V4InteractionAnswer,
  toolName: string,
): T & { inputAdjustments?: Readonly<Record<string, unknown>> } {
  if (toolName !== CREATE_WORKFLOW_TOOL_NAME && toolName !== AMEND_WORKFLOW_TOOL_NAME) {
    return response;
  }
  if (response.decision !== "allow" || answer.content === undefined) return response;
  const adjustment = parseWorkflowSettingsAdjustment(answer.content);
  return adjustment === undefined ? response : { ...response, inputAdjustments: adjustment };
}
