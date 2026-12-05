// ============================================================
// The workflow-actor tool face (the AgentRuntime tool config)
// ============================================================
//
// The sub-agent tool surface must land on the child-runtime tool registration, or in a live transcript
// a judge actor would get the whole interaction toolset too. Two risk classes:
//   1. Hanging and overreach: EnterPlanMode has nobody to approve it in a headless child; AskUserQuestion lets a sub-agent bypass
//      the main agent and ask the user directly (see the subtraction-table comment);
//   2. Escalation of privilege and recursion: CreateWorkflow would let an actor submit another workflow; ReadTopicResource reads parent-session topic resources out of bounds.
// This module is that missing mapping, unfolded by the driver-side runtime factory when building the AgentRuntime.
//
// Personas have no tool tiers: every actor gets the full working toolset minus the subtraction table below;
// "the judge must not change files" is stated in the ask text - ordinary sub-agents do the same (Explore keeps Bash,
// read-only by prompting).

import {
  ASK_USER_QUESTION_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
} from "@spark/contracts";

/** The tool-face slice of AgentRuntimeConfig. */
interface WorkflowActorToolPolicy {
  toolDisallowlist: readonly string[];
}

/**
 * Tools subtracted from the full set: the plan pair - a sub-agent makes no to-be-approved plans; CreateWorkflow would let an actor recursively
 * submit workflows; ReadTopicResource reads parent-session topic resources out of bounds (the former ReadSessionContext was deleted on 2026-11-03). The rest (Bash / Edit / Write / search / web) stay as usual
 * - an actor exists to do work.
 */
const ACTOR_DISALLOWED_TOOLS: readonly string[] = [
  // Sub-agents do not ask people (removed again since 2026-10-19; on 2026-09-23 the parent-session delivery of the confirmation window was once given back to sub-agents).
  // The problem: the system prompt (core/src/context/sections/workflow-actor.ts) kept saying "no tool to ask a person",
  // while the tool surface had AskUserQuestion - model behavior depended on which side it believed; and N parallel sub-agents would each pop a window,
  // the user receiving a string of unrelated questions while the main agent had no idea any of it happened.
  // The fix: the prompt wins, and one channel remains - a sub-agent hands its question to the main agent with `escalate`, and the main agent decides whether
  // to ask the user (docs/dynamic-workflow/launch.md "Permissions inside a run").
  ASK_USER_QUESTION_TOOL_NAME,
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  "CreateWorkflow",
  // The amend entry is the same nested orchestration as CreateWorkflow, listed for the same root cause.
  "AmendWorkflow",
  // Topic resources belong only to bot input the main session has admitted (session-tool design 0.8).
  "ReadTopicResource",
  // A sub-agent must not answer an escalation question for the main agent (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Escalation").
  // A different root cause from the entries above: this is not an out-of-bounds read but **identity** - the whole point of an escalation is handing the judgment
  // to the side that created this workflow; letting another actor casually answer would quietly degrade it into actors
  // persuading each other. An actor asks with `escalate` (always registered); answering belongs to the main session only.
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
];

/**
 * The AgentRuntime tool config of a workflow actor. A pure function, for the driver-side runtime factory to unfold into
 * AgentRuntimeConfig: no narrowing, only subtracting plan and the privilege-escalating meta tools.
 *
 * Covers built-in tools only; MCP / plugin tool filtering is left to the production wiring (the same factory seam).
 */
export function workflowActorToolPolicy(): WorkflowActorToolPolicy {
  return { toolDisallowlist: ACTOR_DISALLOWED_TOOLS };
}
