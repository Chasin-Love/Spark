// ============================================================
// The display label of a workflow run (derived at read time, never written back to dwf_run.name)
// ============================================================
//
// Two reasons for a standalone module:
//   1. **Two read faces share one chain**. The list (ListWorkflowRuns) and the detail (GetWorkflowRun) each assembling the
//      fallback once would drift on some branch, with the symptom that the same run shows different names in two places.
//   2. **Directly unit-testable**. The run service drags a whole dependency chain of AgentRuntime / engine / journal;
//      a pure function should not pay that price just to be asserted on.

import type { DynamicWorkflowRunSummary } from "@spark/contracts";

/**
 * The character cap of a script-derived label. 80 is what a list row can read through; a derived value is a heuristic, and the longer the less label-like.
 */
export const DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS = 80;

/**
 * Derive the display label of a run: `name` -> the script first non-blank line (trimmed, cut at 80) -> runId.
 *
 * Deliberately no "smarter" extraction (first comment, regex for a heading, an agent name): the first line is **honest**
 * ("the script starts with this"), while every extra heuristic is one more way to give a misleading label on somebody else script.
 *
 * The derived result is **never written back** to `dwf_run.name`: persisting it would freeze a display heuristic into data, and afterwards even
 * "does this run actually have a name" becomes unanswerable.
 */
export function resolveDynamicWorkflowRunLabel(input: {
  runId: string;
  name?: string;
  scriptText?: string;
}): Pick<DynamicWorkflowRunSummary, "label" | "labelSource"> {
  // An all-whitespace name is equivalent to unnamed: in the list it is an unclickable blank, not a label.
  const name = input.name?.trim();
  if (name !== undefined && name.length > 0) return { label: name, labelSource: "name" };

  const firstLine = firstNonEmptyLine(input.scriptText);
  if (firstLine !== undefined) {
    return { label: boundLabel(firstLine), labelSource: "script" };
  }

  // Theoretically impossible (submit always carries scriptText). labelSource still reports "script" - the tool face only distinguishes
  // "user-given name" from "derived by us", and one more source value for a branch that should never happen would only make the consumer
  // write one more never-hit check.
  return { label: input.runId, labelSource: "script" };
}

/** The first non-blank line (trimmed). Returns undefined when everything is blank. */
function firstNonEmptyLine(scriptText: string | undefined): string | undefined {
  if (scriptText === undefined) return undefined;
  for (const line of scriptText.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

/**
 * Cut at the cap, and never leave a lone surrogate. The script is external input written by the model, and string literals
 * can carry emoji; half a surrogate pair is neither legal text nor safe for downstream JSON codecs on some runtimes
 * (same treatment as create-workflow boundGraphText and the port payload bounding).
 */
function boundLabel(value: string): string {
  if (value.length <= DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS) return value;
  const cut = value.slice(0, DYNAMIC_WORKFLOW_RUN_LABEL_MAX_CHARS);
  const lastCode = cut.charCodeAt(cut.length - 1);
  const isHighSurrogate = lastCode >= 0xd800 && lastCode <= 0xdbff;
  return isHighSurrogate ? cut.slice(0, -1) : cut;
}
