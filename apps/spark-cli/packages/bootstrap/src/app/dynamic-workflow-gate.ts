import { join } from "node:path";
import type { SkillRoot } from "@spark/contracts";
import { DYNAMIC_WORKFLOW_SKILL_NAME } from "./bundled-skills.js";

/**
 * The dynamic-workflow rollout gate as skill subtraction at the App assembly layer (docs/dynamic-workflow/launch.md "Gray release").
 * The tool-surface subtraction lives in core registerBuiltInTools; the `/` catalog and `/workflow` expansion subtractions live in
 * forge-protocol/slash-commands.ts and builtin-prompt-command.ts respectively; here only the skill removal needing bootstrap-side path derivation.
 */

const SKILL_MANIFEST_FILE_NAME = "SKILL.md";

/**
 * The absolute SKILL.md paths to remove from skill discovery when dynamic workflows are off.
 *
 * Why filter by path instead of by root: NodeSkillAdapter offers only the `disabledPaths` removal mechanism
 * (config.json `skill.<path>.enable=false` also walks it). What is passed in is the bundled skill-package root
 * (bundled-skills.ts); a nonexistent path is just a never-hit Set member with no side effects, and when the package later hosts
 * rollout-unrelated skills, they are not implicated either.
 */
export function collectDynamicWorkflowDisabledSkillPaths(
  bundledSkillRoots: readonly SkillRoot[],
): string[] {
  return bundledSkillRoots.map((root) =>
    join(root.path, DYNAMIC_WORKFLOW_SKILL_NAME, SKILL_MANIFEST_FILE_NAME),
  );
}
