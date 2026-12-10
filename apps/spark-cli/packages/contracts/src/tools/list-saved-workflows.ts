// ============================================================
// ListSavedWorkflows Tool - enumerate the dwf definitions saved in this project
// ============================================================
//
// It and ListWorkflowRuns are **two different things**: that one lists runs that ran (history), this one lists definitions
// that can be run (an inventory). The names are deliberately split on "Runs" / "SavedWorkflows", because the model easiest mistake is asking
// "which workflows are available" as "which workflows have run".

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import { SavedWorkflowEntrySchema, SavedWorkflowInvalidEntrySchema } from "./saved-workflow.js";

export const LIST_SAVED_WORKFLOWS_TOOL_NAME = "ListSavedWorkflows";

export const ListSavedWorkflowsInputSchema = z
  .object({})
  // The same constraint as ListWorkflowRuns: deliberately no cwd input; the tool always scans the current session working directory.
  // The model has no right to scan across projects, which is also the precondition for `sideEffectScope: "none"` to hold.
  .strict();

export type ListSavedWorkflowsInput = z.infer<typeof ListSavedWorkflowsInputSchema>;

export const ListSavedWorkflowsInputJsonSchema = toToolJsonSchema(ListSavedWorkflowsInputSchema);

export const ListSavedWorkflowsOutputSchema = z
  .object({
    workflows: z.array(SavedWorkflowEntrySchema),
    /** Files that could not be read out. Absent when empty - an empty array would hang a noise field on every call. */
    invalid: z.array(SavedWorkflowInvalidEntrySchema).optional(),
  })
  .strict();

export type ListSavedWorkflowsOutput = z.infer<typeof ListSavedWorkflowsOutputSchema>;

export const ListSavedWorkflowsOutputJsonSchema = toToolJsonSchema(ListSavedWorkflowsOutputSchema);
