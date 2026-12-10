// SaveWorkflow's standing description (docs/dynamic-workflow/launch.md "`SaveWorkflow`").
//
// Shortened from 2026-09-21: the file format, argument declarations and writing rules all live in the `dynamic-workflows` skill's "Tool
// reference", with the skill gate guaranteeing they were read. What stays here is the one rule that must be seen **before deciding whether to call**:
// never save on your own initiative. Saving leaves a file in the user's repo, and the model's judgment of "looks fairly generic" is far looser than the user's;
// this threshold must stand permanently, not wait for the skill to load.

import { DYNAMIC_WORKFLOW_SKILL_NAME } from "@spark/contracts";

export const SAVE_WORKFLOW_TOOL_DESCRIPTION = [
  "Save a dynamic-workflow script with its metadata so it can be run again later by name (CreateWorkflow's `saved` source; ListSavedWorkflows lists them). The required `scope` decides whether it lives in this project or globally.",
  "",
  "NEVER call this tool unsolicited: saving writes a file into the user's repository, and that is their decision. When a workflow you just built looks reusable, suggest saving it in one sentence and wait; call SaveWorkflow only after the user agrees, or when the user asks directly.",
  "",
  `Load the \`${DYNAMIC_WORKFLOW_SKILL_NAME}\` skill with the Skill tool first: it carries the file format, the argument declarations and the authoring rules. The call is refused until that skill has been loaded in this session. Pass \`script\` (the body only) or \`script_path\` (a draft file, saved without re-emitting it), never both.`,
].join("\n");
