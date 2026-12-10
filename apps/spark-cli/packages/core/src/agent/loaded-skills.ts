// ============================================================
// "Has a certain skill been loaded in this history?" (docs/dynamic-workflow/authoring.md "The authoring surface")
// ============================================================
// This is the question the skill gate of the workflow authoring tool (tool/handlers/workflow-skill-gate.ts) asks. The criterion deliberately comes from the
// runtime's provider-visible history, rather than a separate session-level Set: the history is what the model remembers right now -
// once compaction squeezes that Skill call out, the skill body is gone too, and the gate should close again; when resume / rewind
// rebuild the history, the answer is rebuilt with it, and no second hydration is needed.

import type { RuntimeMessageEntry } from "./message-history.js";

const SKILL_TOOL_NAME = "Skill";

/**
 * Whether the history has a **successfully completed** `Skill` call that loaded `skillName`.
 *
 * Success = the call the assistant issued has a matching tool result entry that is not an error. A call issued with no result (still running, or rejected)
 * or a result with `isError` does not count. The skill name accepts both the current form `{ skill }` and the old form `{ name }`
 * (contracts' SkillInputSchema accepts both).
 */
export function sessionHasLoadedSkill(
  entries: readonly RuntimeMessageEntry[],
  skillName: string,
): boolean {
  const pendingCallIds = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "attachment") continue;
    const message = entry.message;
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (call.name === SKILL_TOOL_NAME && skillInputNames(call.input) === skillName) {
          pendingCallIds.add(call.id);
        }
      }
      continue;
    }
    if (
      message.role === "tool" &&
      message.toolCallId !== undefined &&
      pendingCallIds.has(message.toolCallId) &&
      message.isError !== true
    ) {
      return true;
    }
  }
  return false;
}

function skillInputNames(input: unknown): string | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const fields = input as { skill?: unknown; name?: unknown };
  if (typeof fields.skill === "string") return fields.skill;
  if (typeof fields.name === "string") return fields.name;
  return undefined;
}
