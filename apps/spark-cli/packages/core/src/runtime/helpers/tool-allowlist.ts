import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  GET_WORKFLOW_RUN_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  RESPOND_TO_COORDINATOR_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  SAVE_WORKFLOW_TOOL_NAME,
  type SessionTaskType,
} from "@spark/contracts";
import { EXPLORE_AGENT_ALLOWED_TOOLS } from "../../subagent/explore-tools.js";
import type { AgentRuntimeConfig } from "../types.js";
import type { DynamicWorkflowToolSurfaceDeferral } from "../../tool/types.js";
import { normalizeToolNameAlias } from "../../tool/tool-visibility.js";

const EXPLORE_AGENT_ALLOWED_TOOL_SET = new Set<string>(EXPLORE_AGENT_ALLOWED_TOOLS);

/**
 * Extra tools a workflow child runtime does not register.
 *
 * Root cause: a workflow child (`/workflow`, `/expert` and script workflow agent calls) is forced into
 * yolo, while its interaction events mirror to the parent session only on the subagent path (`runtime/methods/subagent.ts` is
 * `mirrorSubagentToolEvent`'s only integration point). CreateWorkflow declares alwaysAsk, so a script that compiles
 * script would emit a confirmation request in the child that the parent UI cannot show, hanging until the permission timeout. Not registering the tool at all gives the
 * child a clean 'tool unavailable' error instead of an invisible hang.
 *
 * The long-term fix is to mirror the workflow child's interaction events to the parent session too, handled when the execution engine lands.
 */
const WORKFLOW_CHILD_DISALLOWED_TOOLS = [
  CREATE_WORKFLOW_TOOL_NAME,
  // AmendWorkflow shares CreateWorkflow's alwaysAsk gate and nested-orchestration kind, so it is listed for the same root cause.
  AMEND_WORKFLOW_TOOL_NAME,
  // SaveWorkflow is listed for the **same** root cause: it also declares alwaysAsk, so in a child it would likewise emit a
  // confirmation request the parent UI cannot show and hang to timeout. ListSavedWorkflows is not listed - that ban's reason is having no window to pop,
  // which does not apply to a read-only query (the two run-introspection tools have another root cause, see RUN_INTROSPECTION_TOOLS below).
  SAVE_WORKFLOW_TOOL_NAME,
  // **Structural disallow** - no re-orchestration inside a child. A resume re-executes the whole script (finished nodes replayed, unfinished
  // redispatched), the same capability tier as a fresh CreateWorkflow; even once the 'no window to pop' technical problem disappears after confirmation is waived,
  // nested orchestration (a child launching or reviving runs) stays closed.
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  // ResolveWorkflowQuestion and ResumeWorkflowRun are also **structural disallows**, but they guard a different invariant:
  // the escalation Q&A semantics are 'the actor asks, and the side that created this workflow answers'.
  // Letting a child answer in passing quietly degrades 'handing judgment back to whoever can change that gate' into actors
  // persuading each other - and an actor blocked behind the same gate is precisely the least qualified to decide.
  //
  // **Deliberately duplicated** with bootstrap's `ACTOR_DISALLOWED_TOOLS` (CreateWorkflow already has the same double-listing
  // precedent): that list is the driver-side persona tool-surface subtraction; this one covers every workflow
  // child by taskType, not relying on the driver remembering to write it.
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  // FillWorkflowHole shares AmendWorkflow's root cause (alwaysAsk has no window to pop in a child) plus the same invariant
  // (a gap is the script asking the **main agent** for code, and a sub-agent must not write it for it): listed together.
  FILL_WORKFLOW_HOLE_TOOL_NAME,
] as const;

/**
 * Run-introspection tools a child runtime does not register.
 *
 * A different root cause from the list above: they are read-only and gate-free, but they read through the dwf run port, which lives only on the app top-level
 * runtime - a child runtime must not hold it by invariant (`bootstrap/src/app/dynamic-workflow-run-progress-sink.ts`:
 * if it did, runs launched by the child session would throw events into the parent session's transcript). So in a child runtime they would only report
 * `workflow_introspection_unavailable` (production, 2026-10-20: a workflow child called them 155 times, all failed).
 * Not registered, the model never calls a tool that is certain to fail.
 */
const RUN_INTROSPECTION_TOOLS = [LIST_WORKFLOW_RUNS_TOOL_NAME, GET_WORKFLOW_RUN_TOOL_NAME] as const;

/**
 * A child runtime's taskType: holds no dwf run port (docs/dynamic-workflow/launch.md 'workflow child sessions'),
 * and has no `/workflow` command entry (resolveRuntimeDynamicWorkflowToolSurfaceDeferral below).
 */
const CHILD_TASK_TYPES_WITHOUT_RUN_PORT: ReadonlySet<SessionTaskType> = new Set<SessionTaskType>([
  "subagent_child",
  "workflow_child",
  "nested_workflow_child",
]);

/**
 * The runtime's final tool denylist: the turn-level `toolDisallowlist` plus the structural disallow derived by taskType.
 * Kept here rather than at each child runtime's construction point because there are two of those
 * (`workflow-facade.ts` and `script-workflow-child-runtime.ts`), and two copies of the list would inevitably drift.
 */
export function resolveRuntimeDisallowedTools(
  config: AgentRuntimeConfig,
): readonly string[] | undefined {
  const structural = [
    ...(config.taskType === "workflow_child" ? WORKFLOW_CHILD_DISALLOWED_TOOLS : []),
    ...(config.taskType !== undefined && CHILD_TASK_TYPES_WITHOUT_RUN_PORT.has(config.taskType)
      ? RUN_INTROSPECTION_TOOLS
      : []),
  ];
  if (structural.length === 0) return config.toolDisallowlist;

  const disallowed = new Set(config.toolDisallowlist ?? []);
  for (const toolName of structural) disallowed.add(toolName);
  return [...disallowed];
}

/**
 * The dynamic-workflow rollout gate's value on registerBuiltInTools (docs/dynamic-workflow/launch.md 'Gray release').
 * **Absent means on**: the standalone CLI's TUI and headless write true/false explicitly from --workflow-mode,
 * protocol sessions are controlled by the trusted Host, and workflow_child inherits the parent config. The fail-closed default lives in the
 * standalone CLI entry and the protocol server's appRuntimePreferences, not at this layer.
 *
 * Like resolveRuntimeDisallowedTools, it is collected here instead of written at call sites because the registration surface has **two** entries
 * (the first assembly in helpers/runtime-tools.ts, the branch refresh in methods/embedded-search-branch.ts),
 * and both entries must use the same rule, or refreshing the tool list could re-register workflow tools that were switched off.
 */
export function resolveRuntimeDynamicWorkflowToolsIncluded(runtime: {
  config: AgentRuntimeConfig;
  dynamicWorkflowToolsActivated: boolean;
}): boolean {
  // enabled AND (NOT onDemand OR activated): activation state belongs to the runtime (launch.md 'On demand: activation'),
  // and a non-onDemand session is born activated, so alwaysOn / TUI / headless still look only at enabled here.
  return runtime.config.dynamicWorkflowEnabled !== false && runtime.dynamicWorkflowToolsActivated;
}

/**
 * When the workflow tool surface is 'on, but not yet activated for this session', which un-activated shape this session is in (launch.md 'On demand:
 * activation'). Only an onDemand session is other than "none" before activation; disabled (the capability is undiscoverable anyway), alwaysOn and
 * activated are all "none". Reads the same runtime state as the registration gate above; no separate copy is kept.
 *
 * Fix reason (review CR-01, two rounds): a child runtime has no `/workflow` entry - the command expands only at the top-level session's input facade,
 * and a child runtime is driven directly by the parent's `executeTurn`, so the parent session activating later would not change its tool surface. Hence the child runtime's own tier
 * "subagent": its hint must not promise 'the tools appear in this session once the user sends /workflow'.
 * The verdict is 'is it a child runtime', not 'is it an Agent sub-agent': the first version accepted only `subagent_child` and missed `/expert`'s
 * `workflow_child` (bootstrap/src/app/workflow-facade.ts expands the whole parent config, carrying the onDemand flag over,
 * born un-activated), filing it as "session". The child-runtime list above is reused here rather than listing another.
 */
export function resolveRuntimeDynamicWorkflowToolSurfaceDeferral(runtime: {
  config: AgentRuntimeConfig;
  dynamicWorkflowToolsActivated: boolean;
}): DynamicWorkflowToolSurfaceDeferral {
  if (runtime.config.dynamicWorkflowEnabled === false || runtime.dynamicWorkflowToolsActivated) {
    return "none";
  }
  const taskType = runtime.config.taskType;
  return taskType !== undefined && CHILD_TASK_TYPES_WITHOUT_RUN_PORT.has(taskType)
    ? "subagent"
    : "session";
}

/**
 * Whether Agent always runs in the background (07-subagent.md 'Spark current implementation'). Absent means on; only an explicit false returns to the old shape.
 * Collected here for the same reason as the rollout gate above: both registration entries must use one rule, or a branch refresh would swap Agent into the other shape.
 */
export function resolveRuntimeAgentAlwaysBackground(config: AgentRuntimeConfig): boolean {
  // Fix reason: a workflow child session (/expert node) expands the parent config and inherits the default-on; it reads only one turn's reply,
  // so a background child agent's later completion notification has no reader and the result would be lost. Decided by taskType like the structural disallow, not by the switch.
  if (config.taskType === "workflow_child") return false;
  return config.subagents?.alwaysBackground !== false;
}

export function resolveBuiltInToolAllowlist(
  config: AgentRuntimeConfig,
): readonly string[] | undefined {
  const normalizedAllowlist = normalizeBuiltInToolAllowlist(config.toolAllowlist);

  if (config.toolset !== "explore") {
    return appendChildControlTool(config, normalizedAllowlist);
  }

  if (!normalizedAllowlist) {
    return appendChildControlTool(config, EXPLORE_AGENT_ALLOWED_TOOLS);
  }

  return appendChildControlTool(
    config,
    normalizedAllowlist.filter((toolName) => EXPLORE_AGENT_ALLOWED_TOOL_SET.has(toolName)),
  );
}

function appendChildControlTool(
  config: AgentRuntimeConfig,
  allowlist: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!allowlist) {
    return allowlist;
  }

  if (config.taskType === "subagent_child") {
    if (allowlist.includes(RESPOND_TO_COORDINATOR_TOOL_NAME)) {
      return allowlist;
    }
    // Explore intersects the tool set again before runtime registration, so child control tools must be restored into the final result.
    return [...allowlist, RESPOND_TO_COORDINATOR_TOOL_NAME];
  }

  // workflow child has no allowlist narrowing (the persona has no tool tiers, the tool surface is subtraction-only, see
  // bootstrap's workflow-actor-tools.ts); submit_result / escalate are registered by the includeSubmitResult /
  // includeEscalate gates and need no restoring here.
  return allowlist;
}

function normalizeBuiltInToolAllowlist(
  allowlist: readonly string[] | undefined,
): readonly string[] | undefined {
  return allowlist?.map((toolName) => normalizeToolNameAlias(toolName));
}
