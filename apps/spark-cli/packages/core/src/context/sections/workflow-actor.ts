// ============================================================
// Workflow Actor Identity Section Builder
// ============================================================
//
// The identity segment of a dynamic workflow subagent (workflow child).
//
// It replaces the main session's Agent Identity aimed at user goals: the reader of a subagent is a script, not a person.
// It does **not** replace the other segments of the base - the safety IMPORTANT line and the
// `# Harness` block are reused verbatim from identity, and memory / skills / project instructions are appended by the builder as usual.
// The persona written by the author is overlaid after the opening sentence and before the contract: the role comes ahead of and stands out more than the generic rules, but the opening sentence first states firmly
// "whose what you are, and who the output is for", and the persona cannot overturn it.
//
// The contract used to branch by the persona's tool tier; in live use a zero-tool GLM subagent was pushed by
// "Ground every claim in something you read or ran" to read directories and run commands, and since it has none of those tools,
// it emitted a degenerate `escalate("placeholder")`. The fix is to **state the tool surface firmly**: the subagent first knows what it has,
// and is then told where evidence comes from. After tool tiers were retired,
// every subagent has the full working toolset and the contract is back to one piece of text; the principle of "state the tool surface firmly" is unchanged.

import type { ContextSection, WorkflowActorContext } from "../types.js";
import { estimateTokens } from "../utils.js";
import { buildHarnessBlock, buildSecurityNotice } from "./identity.js";

/** A self-description of the tool surface: one sentence of "what there is" + one sentence of "what there is not", so the model does not guess.*/
const TOOL_SURFACE =
  "You have the regular working tools — reading, searching, editing, running commands — plus `submit_result` and `escalate`. There is no tool that asks a person anything.";

/** The evidence standard: cite what was read/run, and when the ask brings its own material, cite that material; it counts only if it was run, run at the scale the ask names.*/
const EVIDENCE_RULE =
  // "It counts only if it was run" governs honesty, not scale -
  // in live use a subagent substituted one test file and one build for the whole suite the ask named. One more sentence is added to govern scale.
  "Ground every claim in something you read or ran in this session, or in the material the ask gave you, and say which. Cite code as `path:line`. A check counts as passed only if you executed it here; if you could not run it, report it as not run. Run the check an ask names rather than a faster substitute, and say exactly which command you ran.";

function buildWorkflowContract(): string {
  return [
    "# Working inside a workflow",
    `- ${TOOL_SURFACE}`,
    "- Each ask states what to do. When the ask carries a result schema, finish by calling `submit_result` with a conforming value; otherwise your final message is the result.",
    `- ${EVIDENCE_RULE}`,
    "- Report outcomes faithfully. If part of the task is impossible, out of scope, or contradicted by what you found, say so in the result instead of filling a field with a plausible guess. Never fake a passing result to satisfy an instruction.",
    "- When you are blocked by something outside your reach — a gate that cannot pass, instructions that contradict each other, a fact only the run's owner knows — call `escalate`. Questions written in prose reach nobody.",
    // The artifact clause turns "files the subagent writes" from something both discouraged and untracked
    // into a channel with an exit: the subagent still has no artifact tool (only the script can publish, and the trust boundary does not move), but
    // when the ask names an output path, write there and hand the path back, and the script will publish it to the user.
    "- Do not write report or summary files on your own initiative; findings go in the result. When the ask names an output path, write exactly there and return that path in the result — the script publishes it to the user.",
  ].join("\n");
}

function buildWorkflowActorIdentityPrompt(
  actor: WorkflowActorContext,
  midConversationSystem: boolean,
): string {
  const name = actor.name?.trim();
  const named = name ? `, named "${name}"` : "";
  const opening = [
    `You are a subagent inside a dynamic workflow run${named}. A script created you and hands you work one ask at a time; the script — not a person — consumes what you return. There is no user in this conversation to talk to.`,
  ];
  const persona = actor.persona?.trim();
  // A workflow subagent does not use the user-interaction product prefix,
  // so this passage is the first line of system, and no longer starts with a blank line.
  const parts = [
    opening.join("\n"),
    ...(persona ? ["", persona] : []),
    "",
    buildSecurityNotice(),
    "",
    buildHarnessBlock(midConversationSystem),
    "",
    buildWorkflowContract(),
  ];
  return parts.join("\n");
}

export function buildWorkflowActorIdentitySection(
  actor: WorkflowActorContext,
  midConversationSystem = true,
): ContextSection {
  const content = buildWorkflowActorIdentityPrompt(actor, midConversationSystem);
  return {
    name: "Workflow Actor Identity",
    source: "workflow_actor_identity",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
