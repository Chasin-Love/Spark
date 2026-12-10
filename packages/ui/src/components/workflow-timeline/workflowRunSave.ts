// The pure logic of the completion card's "Save / Run again" (docs/dynamic-workflow/transcript-and-notifications.md
// "Saving the run, and running it again"): the name rule, the landing preview, and the message handed to Spark.
//
// Separate from the component for the same reason as globalWorkflowGroupHelpers: these judgments have no React, and should be testable on their own.
import type { SparkSavedWorkflowScope } from "@spark/shared";

/**
 * The legal shape of a name, **word for word the same** as the agent side's `isValidSavedWorkflowName` (@spark/contracts).
 * Writing it again here is not a duplicate implementation but a **pre-echo**: on every keystroke the user needs to know whether this name can be a file name,
 * and that rule itself (charset + length + not `.` / `..`) is the defense against path traversal, and neither side may loosen it.
 * The real ruling is still the agent's: here we only make things clear before the click.
 */
const SAVED_WORKFLOW_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/u;
export const SAVED_WORKFLOW_NAME_MAX_CHARS = 64;

export function isValidSavedWorkflowNameText(name: string): boolean {
  if (name.length === 0 || name.length > SAVED_WORKFLOW_NAME_MAX_CHARS) return false;
  if (!SAVED_WORKFLOW_NAME_PATTERN.test(name)) return false;
  return name.replaceAll(".", "").length > 0;
}

/**
 * The landing preview. A project file writes a relative path (what the user sees in their own repo), a global file writes a home-directory path starting with `~`
 * - that is the **agent machine's** home directory, so a remote project is not offered the global option at all.
 */
export function savedWorkflowPathPreview(scope: SparkSavedWorkflowScope, name: string): string {
  const file = `${name}.dwf.ts`;
  return scope === "global" ? `~/.spark/workflows/${file}` : `.spark/workflows/${file}`;
}

export interface WorkflowSaveDraft {
  name: string;
  scope: SparkSavedWorkflowScope;
  description: string;
}

/**
 * The draft at the moment the popover opens.
 *
 * The name is prefilled only when the run name **itself** satisfies the file-name rule: the run name is a label the model made up in the user's language
 * ("PR 分层评审 · 安全 / 性能 / 架构"), and stuffing it into the name box only yields a value that is guaranteed to error.
 * The description is the reverse: it prefills the run name - that is exactly the one-sentence "what this workflow does", which is what the hub's card needs.
 */
export function initialWorkflowSaveDraft(input: {
  runName?: string;
  scope?: SparkSavedWorkflowScope;
}): WorkflowSaveDraft {
  const runName = input.runName?.trim() ?? "";
  return {
    name: isValidSavedWorkflowNameText(runName) ? runName : "",
    scope: input.scope ?? "project",
    description: runName,
  };
}

function isZh(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

/**
 * The user message sent out by "have Spark distill and save it for me" (docs/dynamic-workflow/transcript-and-notifications.md
 * "The message the lead sends"). Same precedent as the hub's "promote to global": the GUI writes, sends automatically, and the user does not confirm again.
 *
 * Three things must be in the message: **distill** rather than copy (otherwise this path is no different from "save directly"), the few fields the user already
 * filled in, and `run_id` - it is the **only** durable link between this run and the definition the model saves under a name of its own
 * (launch.md "`SaveWorkflow`"). The script does not go into the message: the model has the call that launched this run at hand.
 */
export function buildWorkflowSaveRequestPrompt(input: {
  locale: string;
  runId: string;
  runName?: string;
  name: string;
  scope: SparkSavedWorkflowScope;
  description: string;
}): string {
  const name = input.name.trim();
  const description = input.description.trim();
  const runName = input.runName?.trim();
  if (isZh(input.locale)) {
    const target =
      input.scope === "global" ? 'Save as a global workflow (scope: "global")' : "Save to this project";
    return [
      `Turn the workflow that just finished${runName ? ` "${runName}"` : ""} into a reusable workflow using SaveWorkflow ${target}:`,
      "1. Use the exact script this run executed. Do not change its logic.",
      "2. Turn the values that change between runs into args (with a description and a sensible default), and fill in description and whenToUse.",
      name.length > 0 ? `3. Name it \`${name}\`.` : "3. Pick the name yourself (letters, digits and - _ . only).",
      description.length > 0 ? `4. For the description you can use: ${description}` : "",
      `5. Pass run_id: "${input.runId}" when calling SaveWorkflow, so this run can tell it has been saved.`,
    ]
      .filter((line) => line.length > 0)
      .join("\n");
  }
  const target =
    input.scope === "global"
      ? 'save it as a global workflow (scope: "global")'
      : "save it to this project";
  return [
    `Please distill the workflow that just finished${runName ? ` ("${runName}")` : ""} into a reusable one and ${target} with SaveWorkflow:`,
    "1. Use the script this run actually executed; do not change its logic.",
    "2. Lift the values that change between runs into args (with descriptions and sensible defaults), and write description and whenToUse.",
    name.length > 0
      ? `3. Name it \`${name}\`.`
      : "3. Pick the name yourself (letters, digits and - _ . only).",
    description.length > 0 ? `4. For the description, start from: ${description}` : "",
    `5. Pass run_id: "${input.runId}" to SaveWorkflow, so that run can tell it has been saved.`,
  ]
    .filter((line) => line.length > 0)
    .join("\n");
}
