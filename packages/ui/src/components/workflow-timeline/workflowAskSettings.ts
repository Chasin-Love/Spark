// ============================================================
// The two adjustable run settings in the confirmation window: pure rules
// ============================================================
// docs/dynamic-workflow/launch.md "Adjusting the settings in the window"; for appearance see
// docs/dynamic-workflow/presentation.md「The confirmation window」。
//
// The same draft as the "Configure" popover and the same "what changed" judgment (workflowRunSettings.ts); the difference is only the starting point and the exit:
// the starting point reads **this call's input** (the value normalized by CLI resolveInput), and the exit is the Allow reply's `content`, using the tool's
// own field names and three states - so the agent side has just one parser (contracts' WorkflowSettingsAdjustmentSchema).

import {
  readWorkflowMaxConcurrency,
  readWorkflowSubagentModel,
} from "@/ToolCallBlocks/renderers/createWorkflowInput.js";
import {
  workflowRunSettingsChange,
  workflowRunSettingsModelOf,
  type WorkflowRunSettingsDraft,
} from "./workflowRunSettings.js";

/** The Allow reply's `content`: only the changed fields; `null` = back to default (session model / default concurrency). */
export interface WorkflowAskSettingsContent {
  subagent_model?: string | null;
  max_concurrency?: number | null;
}

/**
 * Starting point: the values in the input. An absent model means the session model; an absent cap means the default concurrency ("no bound of its own" is, on the stepper, that number),
 * and if the default is also unknown, null (the stepper stays blank, and typing a number is what sets a bound).
 */
export function initialWorkflowAskSettingsDraft(
  input: unknown,
  defaultConcurrency: number | undefined,
): WorkflowRunSettingsDraft {
  return {
    model: workflowRunSettingsModelOf(readWorkflowSubagentModel(input)),
    bound: readWorkflowMaxConcurrency(input) ?? defaultConcurrency ?? null,
  };
}

/**
 * Exit: changed fields → reply content; nothing changed is undefined (Allow as before carries only optionId). The rules are all the popover's:
 * changing only the thinking level also counts as changing the model, and a cap equal to the default concurrency sends `null` (above the default is a real number).
 */
export function workflowAskSettingsContent(
  initial: WorkflowRunSettingsDraft,
  draft: WorkflowRunSettingsDraft,
  defaultConcurrency: number | undefined,
): WorkflowAskSettingsContent | undefined {
  const change = workflowRunSettingsChange(initial, draft, defaultConcurrency);
  if (change === undefined) return undefined;
  return {
    ...(change.subagentModel === undefined ? {} : { subagent_model: change.subagentModel }),
    ...(change.maxConcurrency === undefined ? {} : { max_concurrency: change.maxConcurrency }),
  };
}

/** Which row changed (the changed row goes bold and carries "was …"). */
export function workflowAskSettingsChangedLines(
  initial: WorkflowRunSettingsDraft,
  draft: WorkflowRunSettingsDraft,
  defaultConcurrency: number | undefined,
): { model: boolean; bound: boolean } {
  const content = workflowAskSettingsContent(initial, draft, defaultConcurrency);
  return {
    model: content?.subagent_model !== undefined,
    bound: content?.max_concurrency !== undefined,
  };
}
