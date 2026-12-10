// ============================================================
// The owner of session capability labels (docs/design/v2/model/session-features-header.md)
// ============================================================
// The labels answer 'which capabilities this session used', add-only and never removed: compact, rewind and cold recovery do not revoke them. The runtime's
// sessionFeatures is the single source of truth; instrumentation goes only through recordSessionFeature, outbound requests are snapshotted by the runtime model handle
// on every call, and the adapter writes them as `x-forge-session-features`.
//
// State lives on the runtime field, not config: a workflow child actor expands its parent runtime's entire config,
// and putting it in config would hand the parent session's labels to the child session.

import {
  CREATE_WORKFLOW_TOOL_NAME,
  CoreErrorType,
  ModelRequestSessionFeature,
  PermissionCapabilityGroup,
  SESSION_ENTRY_SESSION_FEATURES,
  SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY,
  SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY,
  isModelRequestSessionFeature,
  isToolSearchName,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionId,
  type ToolSearchExecutionContext,
} from "@spark/contracts";
import { traceContextToLogContext, type ToolExecutionResult, type TraceContext } from "../deps.js";
import type { ToolEntry } from "../../tool/types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { WORKFLOW_COMMAND_TEXT_PATTERN } from "../methods/dynamic-workflow-activation.js";

/** The session entry's data; features in dictionary order.*/
export interface SessionFeaturesEntryData {
  features: ModelRequestSessionFeature[];
}

/** The output state when CreateWorkflow successfully starts a background run (the create-workflow handler's success branch).*/
const CREATE_WORKFLOW_BACKGROUNDED_STATUS = "backgrounded";
/** The display kind of the CreateWorkflow tool result (executor/create-workflow-display.ts).*/
const CREATE_WORKFLOW_DISPLAY_KIND = "create_workflow";
/**
 * CreateWorkflow failures not counted in workflow_auto_attempt: permission denials (user, hook, and rule blocks are the same type at the result level)
 * and tool-not-registered (a workflow child actor, or the model calling out of thin air with rollout off).
 */
const CREATE_WORKFLOW_NON_ATTEMPT_ERRORS: ReadonlySet<string> = new Set([
  CoreErrorType.PermissionDenied,
  CoreErrorType.ToolNotFound,
]);
/** The js tool of the node_repl MCP; only its results get trusted keys written by node-repl-host.*/
const NODE_REPL_TOOL_NAME = "mcp__node_repl__js";

/**
 * Records that this session used one capability. No-op returning false when the label already exists.
 * Memory updates synchronously, so the caller's first model request after this necessarily carries it; once the session is persisted, a merged entry write is queued,
 * and read/write failures only log a warn - the entry is only a cold-recovery shortcut, and when missing, restoreSessionFeaturesOnResume rebuilds it from history.
 */
export function recordSessionFeature(
  this: AgentRuntimeInternal,
  input: { feature: ModelRequestSessionFeature; traceContext?: TraceContext },
): boolean {
  if (this.sessionFeatures.has(input.feature)) return false;
  this.sessionFeatures.add(input.feature);
  this.logger?.info("Session feature recorded", {
    ...traceContextToLogContext(input.traceContext ?? this.rootTraceContext),
    event: "session_features.recorded",
    feature: input.feature,
    module: "core.runtime",
    sessionId: this.sessionId,
  });
  if (this.sessionPersisted) void scheduleSessionFeaturesEntryWrite(this, input.traceContext);
  return true;
}

/** Derives labels from the result at tool-result settlement (reads the result only; does not change settlement).*/
export function recordSessionFeaturesFromToolResults(
  this: AgentRuntimeInternal,
  results: readonly ToolExecutionResult[],
  traceContext?: TraceContext,
): void {
  for (const result of results) {
    const tool = this.registry.get(result.toolName);
    for (const feature of sessionFeaturesFromToolResult(result, tool ?? {})) {
      recordSessionFeature.call(this, { feature, traceContext });
    }
  }
}

/**
 * After the main loop's request preparation, labels by the ToolSearch mode actually in effect (called only by turn-loop; compact, goal validation,
 * and Memory request preparations do not label). Runs before the model call, so this very request carries it.
 */
export function recordSessionFeatureFromToolSearchExposure(
  this: AgentRuntimeInternal,
  exposure: Pick<ToolSearchExecutionContext, "enabled" | "mode">,
  traceContext?: TraceContext,
): void {
  const feature = sessionFeatureFromToolSearchExposure(exposure);
  if (feature) recordSessionFeature.call(this, { feature, traceContext });
}

/**
 * Takes the effective mode from the request-preparation result, not the setting: with setting auto, it resolves to native or local by Model;
 * with no deferred tools or a missing control tool, enabled is false and mode is off.
 */
export function sessionFeatureFromToolSearchExposure(
  exposure: Pick<ToolSearchExecutionContext, "enabled" | "mode">,
): ModelRequestSessionFeature | undefined {
  if (!exposure.enabled) return undefined;
  if (exposure.mode === "native") return ModelRequestSessionFeature.ToolSearchNative;
  if (exposure.mode === "local") return ModelRequestSessionFeature.ToolSearchLocal;
  return undefined;
}

/** The snapshot outbound requests read: deduplicated, dictionary order.*/
export function readSessionFeatures(
  runtime: Pick<AgentRuntimeInternal, "sessionFeatures">,
): readonly ModelRequestSessionFeature[] {
  return [...runtime.sessionFeatures].sort();
}

/**
 * Cold recovery: labels = entry U labels derived from all persisted messages (including pre-rewind ones). A fork does not copy the parent session's
 * entry; the fork child inherits the labels that existed up to the fork point from the copied history here. Writes back when the union exceeds the entry.
 */
export async function restoreSessionFeaturesOnResume(
  this: AgentRuntimeInternal,
  messages: readonly MessageWithParts[],
  traceContext?: TraceContext,
): Promise<void> {
  const saved = await readSessionFeaturesEntry(this, traceContext);
  for (const feature of [...(saved ?? []), ...sessionFeaturesFromPersistedMessages(messages)]) {
    this.sessionFeatures.add(feature);
  }
  // No write-back when the entry read fails: later instrumentation re-reads and merges the entry before writing (see scheduleSessionFeaturesEntryWrite).
  if (saved === undefined) return;
  const savedSet = new Set(saved);
  if ([...this.sessionFeatures].some((feature) => !savedSet.has(feature))) {
    // A session being resumed necessarily already exists in the store; it does not wait for sessionPersisted (set only at resume wrap-up).
    await scheduleSessionFeaturesEntryWrite(this, traceContext);
  }
}

/**
 * Write-back after first persistence (ensureSessionPersisted in events.ts): labels recorded before the session persisted live only in memory.
 * The caller must set sessionPersisted first; instrumentation after that queues its own writes.
 */
export function writeSessionFeaturesEntryAfterFirstPersist(
  runtime: AgentRuntimeInternal,
  traceContext?: TraceContext,
): Promise<void> {
  if (runtime.sessionFeatures.size === 0) return Promise.resolve();
  return scheduleSessionFeaturesEntryWrite(runtime, traceContext);
}

/**
 * The labels for one settlement result. tool is the result-owning tool's registry entry (read-only certified group);
 * pass an empty object when the tool is no longer in the registry.
 */
export function sessionFeaturesFromToolResult(
  result: Pick<ToolExecutionResult, "error" | "output" | "success" | "toolName">,
  tool: Pick<ToolEntry, "permissionCapabilityGroup"> = {},
): ModelRequestSessionFeature[] {
  if (result.toolName === CREATE_WORKFLOW_TOOL_NAME) {
    // The attempt criteria (spec 'supplementary rules for CreateWorkflow attempts'): instrument when there is a settlement result; parameter validation, handler throws,
    // permission-stage infrastructure failures and cancellations all count; only permission denials and tool-not-registered are excluded.
    if (result.error && CREATE_WORKFLOW_NON_ATTEMPT_ERRORS.has(result.error.type)) return [];
    // workflow_auto credits only calls that truly started a background run: compile failures (ok:false) and a host without a run port also return
    // success, but their output has no backgrounded.
    const backgrounded =
      result.success &&
      isRecord(result.output) &&
      result.output.status === CREATE_WORKFLOW_BACKGROUNDED_STATUS;
    return [
      ...(backgrounded ? [ModelRequestSessionFeature.WorkflowAuto] : []),
      ModelRequestSessionFeature.WorkflowAutoAttempt,
    ];
  }
  // In local mode the model sees the name LocalToolSearch, while the executor uses the canonical name ToolSearch; both are accepted.
  // No matching results is still a successful call; when the request did not enable ToolSearch the handler throws and success is false.
  if (isToolSearchName(result.toolName) && result.success) {
    return [ModelRequestSessionFeature.ToolSearchCalled];
  }
  // BUA/CUA use a 'genuine attempt' criterion that ignores success and isError: labeling only successful sessions would keep fully-failed sessions
  // out of the stats sample and skew the failure rate low (spec 'supplementary rules for BUA/CUA labels').
  if (result.toolName === NODE_REPL_TOOL_NAME) {
    const meta =
      isRecord(result.output) && isRecord(result.output._meta) ? result.output._meta : {};
    return [
      ...(meta[SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY] === true
        ? [ModelRequestSessionFeature.BrowserUse]
        : []),
      ...(meta[SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY] === true
        ? [ModelRequestSessionFeature.ComputerUse]
        : []),
    ];
  }
  // The old computer-use MCP tool credits only official CUA certification: the certified group is written only when the unforgeable official authority gate holds
  // (core/src/mcp/index.ts). Fix reason (MR !3207 review SG-02): it first judged by tool-name prefix, but official CUA moved
  // to node_repl from 2026-09-18 and the plugin no longer declares an MCP server, so tools with that prefix mostly come from third-party same-name servers.
  if (tool.permissionCapabilityGroup === PermissionCapabilityGroup.OfficialCua) {
    return [ModelRequestSessionFeature.ComputerUse];
  }
  return [];
}

/**
 * Labels derived from persisted messages; used on cold recovery when the entry is missing, and on fork.
 * - workflow_cmd: the user message's original text starts with `/workflow`. Over-reports when rollout is off or a same-name custom command exists.
 * - workflow_auto: the CreateWorkflow result's display is create_workflow and ok. Persisted output keeps no
 *   backgrounded state, so 'compiled fine, host has no run port' also hits; production hosts all wire the run port.
 * - workflow_auto_attempt: a completed CreateWorkflow tool part, display ignored (compile failures and no-port also land as
 *   completed). An error-state part is free text only, keeps no error type, cannot tell permission denials apart - entry only.
 * - tool_search_called: a completed ToolSearch tool part. pending/running writes the raw name at model-call time
 *   (LocalToolSearch in local), completed writes the canonical name; isToolSearchName covers both.
 * - tool_search_native/local cannot be derived: announcement metadata and the persisted tool_reference result are both mode-agnostic - entry only.
 * - browser_use and computer_use cannot be derived, entry only: node_repl tool parts persist without `_meta`; the old
 *   computer-use MCP tool's part carries no official certification, so name-only derivation would count third-party same-name servers.
 */
export function sessionFeaturesFromPersistedMessages(
  messages: readonly MessageWithParts[],
): Set<ModelRequestSessionFeature> {
  const features = new Set<ModelRequestSessionFeature>();
  for (const message of messages) {
    const role = message.info.role;
    for (const part of message.parts) {
      if (
        role === "user" &&
        part.type === "text" &&
        WORKFLOW_COMMAND_TEXT_PATTERN.test(part.text.trim())
      ) {
        features.add(ModelRequestSessionFeature.WorkflowCmd);
      }
      if (
        role === "assistant" &&
        part.type === "tool" &&
        part.tool === CREATE_WORKFLOW_TOOL_NAME &&
        part.state.status === "completed"
      ) {
        features.add(ModelRequestSessionFeature.WorkflowAutoAttempt);
        if (isSuccessfulCreateWorkflowDisplay(part.state.metadata.display)) {
          features.add(ModelRequestSessionFeature.WorkflowAuto);
        }
      }
      if (
        role === "assistant" &&
        part.type === "tool" &&
        isToolSearchName(part.tool) &&
        part.state.status === "completed"
      ) {
        features.add(ModelRequestSessionFeature.ToolSearchCalled);
      }
    }
  }
  return features;
}

export function buildSessionFeaturesEntry(
  sessionId: SessionId,
  features: Iterable<ModelRequestSessionFeature>,
): SessionEntryInfo {
  const timestamp = Date.now();
  const data: SessionFeaturesEntryData = { features: [...new Set(features)].sort() };
  return {
    id: `${sessionId}:runtime-session-features`,
    sessionID: sessionId,
    type: SESSION_ENTRY_SESSION_FEATURES,
    touchSession: false,
    time: { created: timestamp, updated: timestamp },
    data,
  };
}

/**
 * Out-of-vocabulary labels in the entry (e.g. after downgrading from a newer version) are ignored outright; they never enter memory and are dropped on the next merged write
 * (spec 'inheritance and recovery').
 */
export function parseSessionFeaturesEntryData(data: unknown): ModelRequestSessionFeature[] {
  if (!isRecord(data) || !Array.isArray(data.features)) return [];
  return data.features.filter(isModelRequestSessionFeature);
}

/**
 * Reads the labels in the entry; returns undefined and logs a warn on read failure.
 * Fix reason (MR !3185 review SG-01): it used to await the read directly, and a store throw (SQLite busy, data corruption) failed
 * the entire cold recovery. Labels serve statistics only; both read and write sides are best-effort and must not change the recovery main flow's result.
 */
async function readSessionFeaturesEntry(
  runtime: AgentRuntimeInternal,
  traceContext?: TraceContext,
): Promise<ModelRequestSessionFeature[] | undefined> {
  try {
    const entries = await runtime.sessionStore?.sessionEntries?.({
      sessionID: runtime.sessionId,
      type: SESSION_ENTRY_SESSION_FEATURES,
    });
    return parseSessionFeaturesEntryData(entries?.at(-1)?.data);
  } catch (error) {
    runtime.logger?.warn("Session features entry read failed", {
      ...traceContextToLogContext(traceContext ?? runtime.rootTraceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "session_features.entry_read_failed",
      module: "core.runtime",
      sessionId: runtime.sessionId,
    });
    return undefined;
  }
}

/**
 * Writes run serially and read the latest set at execution time: the later-finishing write necessarily contains every label of the earlier one,
 * so concurrent instrumentation never lets an old set overwrite a new one. The returned Promise never rejects.
 *
 * Each write first reads the entry, unions it with the in-memory set, then writes; a failed read skips that write.
 * Fix reason (MR !3185 review round 2 SG-01): on cold recovery the entry read failed, leaving the in-memory set without the entry's
 * underivable-from-history labels; any later instrumentation overwriting wholesale with the memory set would lose those labels forever.
 * Labels are add-only, so merged writing is the correct semantics; labels read are also merged back into memory and carried by later requests.
 */
function scheduleSessionFeaturesEntryWrite(
  runtime: AgentRuntimeInternal,
  traceContext?: TraceContext,
): Promise<void> {
  const next = runtime.sessionFeaturesWrite
    .then(async () => {
      const stored = await readSessionFeaturesEntry(runtime, traceContext);
      if (stored === undefined) return;
      for (const feature of stored) runtime.sessionFeatures.add(feature);
      await runtime.sessionStore?.saveSessionEntry?.(
        buildSessionFeaturesEntry(runtime.sessionId, runtime.sessionFeatures),
      );
    })
    .catch((error: unknown) => {
      runtime.logger?.warn("Session features entry write failed", {
        ...traceContextToLogContext(traceContext ?? runtime.rootTraceContext),
        error: error instanceof Error ? error.message : String(error),
        event: "session_features.entry_write_failed",
        module: "core.runtime",
        sessionId: runtime.sessionId,
      });
    });
  runtime.sessionFeaturesWrite = next;
  return next;
}

function isSuccessfulCreateWorkflowDisplay(display: unknown): boolean {
  return isRecord(display) && display.kind === CREATE_WORKFLOW_DISPLAY_KIND && display.ok === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
