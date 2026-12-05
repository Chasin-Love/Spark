// ============================================================
// On-demand activation of the dynamic workflow tool surface (docs/dynamic-workflow/launch.md, "On demand: activation")
// ============================================================
// A session whose gray mode is `onDemand` does not register the ten workflow tools at birth (nor does the Agent / Task description have that line about
// CreateWorkflow), until this session truly needs them for the first time: the user types `/workflow`, the GUI presses
// Resume / Config on this session's run, a saved workflow is launched directly from the hub, or a session whose record already has a workflow is resumed. Activation only adds, never removes:
// once a session has a run, the model needs tools such as GetWorkflowRun from then on to pick up notifications; compaction does not turn it off
// (compare the skill gate: that one asks "can the model still see it now", and this one asks "has this session ever had a workflow").
//
// The state owner is the runtime (dynamicWorkflowToolsActivated), not the config: AgentRuntime copied the
// config at construction, and the runtimeConfig object in the assembly layer closure cannot see the runtime flip.

import {
  SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionId,
  type TraceContext,
} from "@spark/contracts";
import { traceContextToLogContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { AgentRuntimeConfig } from "../types.js";
import { isDynamicWorkflowToolName } from "../../tool/index.js";
import { refreshBranchAwareBuiltInTools } from "./embedded-search-branch.js";

/** The source of the activation, written into the session entry for troubleshooting; behaviorally the four are equivalent. */
export type DynamicWorkflowActivationSource =
  | "command"
  | "run_control"
  | "resume_entry"
  | "resume_history";

export interface DynamicWorkflowActivationEntryData {
  activated: true;
  source: DynamicWorkflowActivationSource;
}

/**
 * The built-in `/workflow` command name (BUILTIN_WORKFLOW_COMMAND_NAME in bootstrap/src/builtin-workflow-command.ts).
 * core does not depend on bootstrap, so it is written here as the literal from the reserved-word table; what a user message persists is `displayInput`, the command original.
 * The history derivation of the session capability labels (session-features) reuses the same criterion.
 */
export const WORKFLOW_COMMAND_TEXT_PATTERN = /^\/workflow(?:\s|$)/i;

/** A session activated at birth: not onDemand (alwaysOn, TUI / headless / subagent without this field set). */
export function resolveInitialDynamicWorkflowToolsActivated(config: AgentRuntimeConfig): boolean {
  return config.dynamicWorkflowToolsOnDemand !== true;
}

/**
 * Activate this session's workflow tool surface. A no-op returning false when already activated (including activated at birth).
 * Order: flip the state first, then re-register (the gate shared by the two registration entries reads exactly this state), then write the entry; re-registration completes synchronously,
 * so the first model request the caller sends after it returns must carry the ten tools.
 */
export async function activateDynamicWorkflowTools(
  this: AgentRuntimeInternal,
  input: { source: DynamicWorkflowActivationSource; traceContext?: TraceContext },
): Promise<boolean> {
  if (this.dynamicWorkflowToolsActivated) return false;
  markDynamicWorkflowToolsActivated(this, input.source);
  // An entry write failure only logs a warn and is not thrown upward. Reason: throwing used to make `/workflow` / Resume report an error while the tool surface was already
  // activated (only adds, never removes), and later calls would no-op because already activated, forming "operation failed but state in effect". The entry is only a shortcut for the cold resume
  // history scan: every activation source leaves a `/workflow` or CreateWorkflow call in the record,
  // and when restoreDynamicWorkflowActivationOnResume lacks an entry it judges activation from history and writes it back.
  try {
    await persistDynamicWorkflowActivation(this);
  } catch (error) {
    this.logger?.warn("Dynamic workflow activation entry write failed", {
      ...traceContextToLogContext(input.traceContext ?? this.rootTraceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.activation_entry_write_failed",
      module: "core.runtime",
      sessionId: this.sessionId,
    });
  }
  this.logger?.info("Dynamic workflow tools activated", {
    ...traceContextToLogContext(input.traceContext ?? this.rootTraceContext),
    event: "dynamic_workflow.tools_activated",
    module: "core.runtime",
    sessionId: this.sessionId,
    source: input.source,
  });
  return true;
}

/**
 * Cold resume: judge by the entry or history whether this session has ever had a workflow (launch.md, "What activates", third row).
 * The history criterion covers two kinds of sessions: those born alwaysOn and later flipped to onDemand by the Host; and those persisted before this rule.
 * It has work to do only when the runtime is not yet activated; messages are all persisted messages in the session store (including those before rewind;
 * "has ever" does not change with the branch).
 */
export async function restoreDynamicWorkflowActivationOnResume(
  this: AgentRuntimeInternal,
  messages: readonly MessageWithParts[],
): Promise<void> {
  if (this.dynamicWorkflowToolsActivated) return;
  const entries = await this.sessionStore?.sessionEntries?.({
    sessionID: this.sessionId,
    type: SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
  });
  const source: DynamicWorkflowActivationSource | undefined =
    entries !== undefined && entries.length > 0
      ? "resume_entry"
      : persistedMessagesShowDynamicWorkflow(messages)
        ? "resume_history"
        : undefined;
  if (source === undefined) return;
  markDynamicWorkflowToolsActivated(this, source);
  // Do not rewrite when the entry is already present; add one judged from history, so the next resume need not scan again. Written directly without going through
  // persistDynamicWorkflowActivation: in resume sessionPersisted is set only at the end, and a session being resumed
  // necessarily already exists in the store.
  if (source === "resume_history") await writeDynamicWorkflowActivationEntryIfActivated(this);
}

/** Whether the persisted messages have a `/workflow` command, or any call of the ten tools. */
export function persistedMessagesShowDynamicWorkflow(
  messages: readonly MessageWithParts[],
): boolean {
  for (const message of messages) {
    const role = message.info.role;
    for (const part of message.parts) {
      if (
        role === "user" &&
        part.type === "text" &&
        WORKFLOW_COMMAND_TEXT_PATTERN.test(part.text.trim())
      )
        return true;
      if (role === "assistant" && part.type === "tool" && isDynamicWorkflowToolName(part.tool))
        return true;
    }
  }
  return false;
}

/**
 * At first persistence (ensureSessionPersisted in events.ts) write the entry: when `/workflow` arrives as the first round of a session,
 * activation comes before the session is persisted, and at that moment persistDynamicWorkflowActivation has nowhere to write.
 */
export async function writeDynamicWorkflowActivationEntryIfActivated(
  runtime: AgentRuntimeInternal,
): Promise<void> {
  if (runtime.config.dynamicWorkflowToolsOnDemand !== true) return;
  if (
    !runtime.dynamicWorkflowToolsActivated ||
    runtime.dynamicWorkflowActivationSource === undefined
  )
    return;
  await runtime.sessionStore?.saveSessionEntry?.(
    buildDynamicWorkflowActivationEntry(runtime.sessionId, runtime.dynamicWorkflowActivationSource),
  );
}

export function buildDynamicWorkflowActivationEntry(
  sessionId: SessionId,
  source: DynamicWorkflowActivationSource,
): SessionEntryInfo {
  const timestamp = Date.now();
  const data: DynamicWorkflowActivationEntryData = { activated: true, source };
  return {
    id: `${sessionId}:runtime-dynamic-workflow-activation`,
    sessionID: sessionId,
    type: SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
    touchSession: false,
    time: { created: timestamp, updated: timestamp },
    data,
  };
}

function markDynamicWorkflowToolsActivated(
  runtime: AgentRuntimeInternal,
  source: DynamicWorkflowActivationSource,
): void {
  runtime.dynamicWorkflowToolsActivated = true;
  runtime.dynamicWorkflowActivationSource = source;
  // The same entry as branch refresh: it already re-registers all built-in tools by the shared gate (the Agent / Task description switches back to the version with
  // CreateWorkflow accordingly) and clears cachedTools.
  refreshBranchAwareBuiltInTools(runtime);
}

async function persistDynamicWorkflowActivation(runtime: AgentRuntimeInternal): Promise<void> {
  if (!runtime.sessionPersisted) return;
  await writeDynamicWorkflowActivationEntryIfActivated(runtime);
}
