import { resolveToolSearchMode } from "../../tool/search/exposure.js";
import { WAIT_FOR_MCP_SERVERS_TOOL_NAME } from "@spark/contracts";
import { isMcpServerWaitOffered } from "./mcp.js";
import type {
  CollaborationMode,
  ExecutionShellSelection,
  Model,
  ModelSelection,
  ModelToolContract,
  PermissionBrokerRequest,
  ProjectId,
  SessionEvent,
  SessionEventSink,
  SessionEventStorePort,
  SessionId,
  SessionProjection,
  TraceContext,
  ToolExecutor,
  ToolRegistry,
  ContextBuilder,
} from "../deps.js";
import { isInspectablePermissionBroker, projectIdFromDirectory } from "../helpers/index.js";
import {
  deriveChildClientPorts,
  type ChildClientPortsContext,
  type ClientFacingPorts,
} from "../helpers/child-client-ports.js";
import type { AgentRuntimeConfig, ActiveTurnInfo } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { cloneModelSelection } from "../model-selection.js";
import { applyRuntimeExecutionState } from "../execution-state.js";

import { mirrorSubagentInteractionEvent } from "../../subagent/tool-event-mirror.js";
import { orderProviderVisibleToolContracts } from "../../tool/provider-visible-order.js";
import { projectToolModelContract } from "../../tool/model-contract.js";
import { rebuildContextPrefix } from "./context-refresh.js";
import { supersedeContextComposition } from "../context-composition/state.js";
import { filterEmbeddedSearchRuntimeVisibleTools } from "./embedded-search-branch.js";
import {
  getSessionShellSelection as readSessionShellSelection,
  initializeSessionShellEnvironmentIfNeeded as initializeSessionShellEnvironment,
  type SessionShellEnvironmentCandidate,
} from "./session-shell-environment.js";

export async function setExecutionState(
  this: AgentRuntimeInternal,
  input: { mode?: string; planEnabled?: boolean },
  traceContext?: TraceContext,
): Promise<void> {
  await applyRuntimeExecutionState(this, input, { source: "command", traceContext });
}

export function updateConfig(
  this: AgentRuntimeInternal,
  patch: Pick<AgentRuntimeConfig, "mode" | "planEnabled" | "outputStyle">,
): void {
  if (patch.mode !== undefined || patch.planEnabled !== undefined) {
    const previous = resolveExecutionState(this.config);
    const next = resolveExecutionState(patch, previous);
    Object.assign(this.config, next);
    if (previous.planEnabled !== next.planEnabled)
      this.needsPlanModeExitReminder = !next.planEnabled;
  }
  if ("outputStyle" in patch) {
    this.config.outputStyle = patch.outputStyle;
    if (!this.activeTurn) {
      rebuildContextPrefix(this);
    }
  }
}

export function initializeSessionShellEnvironmentIfNeeded(
  this: AgentRuntimeInternal,
  selection: SessionShellEnvironmentCandidate,
): boolean {
  return initializeSessionShellEnvironment(this, selection);
}

export function getSessionShellSelection(
  this: AgentRuntimeInternal,
): ExecutionShellSelection | undefined {
  return readSessionShellSelection(this);
}

export function getMode(this: AgentRuntimeInternal): CollaborationMode {
  return this.config.mode ?? "build";
}

export function getPlanEnabled(this: AgentRuntimeInternal): boolean {
  return resolveExecutionState(this.config).planEnabled;
}

export function getSessionModelSelection(this: AgentRuntimeInternal): ModelSelection | undefined {
  return this.sessionModelSelection && cloneModelSelection(this.sessionModelSelection);
}

export function setSessionModelSelection(
  this: AgentRuntimeInternal,
  selection: ModelSelection | undefined,
): void {
  // Recovery/config refresh may clear an invalid selection; an unbound one must not borrow the default model, and it does not affect the executing Active Model.
  this.sessionModelSelection = selection && cloneModelSelection(selection);
}

export function getProjectId(this: AgentRuntimeInternal): ProjectId {
  // Bash cd changes the execution cwd, but project identity must not drift with a tool-internal cwd.
  // A managed-worktree session derives by mapping back to the source repository's path, sharing the permission record with the project (docs/git/worktree.md section 6.6.3).
  return projectIdFromDirectory(this.config.projectDirectory ?? this.workspaceRoot);
}

export function setWorkingDirectory(this: AgentRuntimeInternal, cwd: string): void {
  // Bash cwd persistence should affect only the current runtime session; it must not change the workspace identity.
  this.workingDirectory = cwd;
}

export async function ensureSessionPersistedForExternalActivity(
  this: AgentRuntimeInternal,
  input: string,
  options?: { traceContext?: TraceContext },
): Promise<void> {
  await this.ensureSessionPersisted(input, options?.traceContext ?? this.rootTraceContext);
}

export function getActiveTurnInfo(this: AgentRuntimeInternal): ActiveTurnInfo | undefined {
  const activeTurn = this.activeTurn;
  if (!activeTurn) return undefined;
  return {
    kind: activeTurn.kind,
    ...(activeTurn.inputId === undefined ? {} : { inputId: activeTurn.inputId }),
    queueLength: activeTurn.pendingInputs.length,
    steerable: activeTurn.steerable,
    turnId: activeTurn.turnId,
  };
}

export function getTools(this: AgentRuntimeInternal, model?: Model): ModelToolContract[] {
  this.cachedTools ??= filterRuntimeVisibleTools.call(this, this.registry.toContracts());
  return this.cachedTools
    .filter(
      (tool) =>
        (tool.name !== "ToolSearch" && tool.name !== "DeferredToolCall") ||
        !model ||
        resolveToolSearchMode(model, this.config.toolSearch?.mode) !== "off",
    )
    .filter((tool) => tool.name !== "WebSearch" || shouldExposeWebSearch.call(this, model))
    .filter(
      (tool) => tool.name !== WAIT_FOR_MCP_SERVERS_TOOL_NAME || isMcpServerWaitOffered(this, model),
    )
    .map((tool) => projectToolModelContract(tool, this.registry.get(tool.name), { model }));
}

export function invalidateToolCache(this: AgentRuntimeInternal): void {
  this.cachedTools = null;
  // The tool set changed (MCP, page tools, registry rewrite): the next request's composition changes with it.
  supersedeContextComposition(this, "tools");
}

export function getToolRegistry(this: AgentRuntimeInternal): ToolRegistry {
  return this.registry;
}

export function getToolExecutor(this: AgentRuntimeInternal): ToolExecutor {
  return this.executor;
}

export function subscribeEvents(this: AgentRuntimeInternal, sink: SessionEventSink): () => void {
  this.eventSinks.add(sink);
  return () => {
    this.eventSinks.delete(sink);
  };
}

/**
 * Seam one for external child runtimes: hand over this runtime's session event store.
 *
 * A child runtime constructed outside the class (bootstrap's dwf actor / legacy script workflow) must share the same store with the parent
 * runtime, or child-session events land in a private store nobody can read and v4's
 * `loadPersistedEvents(childSessionId)` is always empty - the transcript stays blank forever. Child events are still persisted under the child's own
 * sessionId, and the two sessions do not overwrite each other in the one store (`subagent.ts:280`'s
 * `eventStore: this.eventStore` is the same convention).
 */
export function getSessionEventStore(this: AgentRuntimeInternal): SessionEventStorePort {
  return this.eventStore;
}

/**
 * Seam two for external child runtimes: fan the child session's raw events out to this runtime's external sink set.
 *
 * Exactly the semantics of `subagent.ts:338`'s `notifyEventSinks(event, {...trace, sessionId: childSessionId})`:
 * keep the child sessionId (the protocol layer routes by it to the detached live session); notify only, never append.
 *
 * The child runtime must install this call as its own `deps.eventSink` at **construction time**:
 * `ensureSessionPersistedForExternalActivity` writes SessionTitleUpdated as sequenceNumber 1,
 * and the v4 gateway drains only continuous seq - a subscription attached after construction starts at seq 2 and would wait forever for a seq 1 that never comes.
 */
export async function notifyExternalChildSessionEvent(
  this: AgentRuntimeInternal,
  input: {
    childSessionId: SessionId;
    event: SessionEvent;
    traceContext?: TraceContext;
    interactionOrigin?: ChildClientPortsContext;
  },
): Promise<void> {
  const traceContext = input.traceContext ?? this.rootTraceContext;
  // Notify only, never append: the child runtime already persisted this event under its own sessionId,
  // and going through the parent runtime's append path would put two copies of the same event in the shared store.
  await this.notifyEventSinks(input.event, { ...traceContext, sessionId: input.childSessionId });
  if (input.interactionOrigin === undefined) return;
  // Bug root cause (2026-09-23, real machine): the guarded dwf actor's permission request reached the desktop via the parent broker, but V4's
  // confirmation window is generated only from the **parent session's** live-projected PermissionRequested; this event lives only in the child session, the window never appears, and the
  // actor waits forever. The same mirroring as core subagent (only interactions are mirrored; the parent timeline gets no tool activity), and likewise notify-only, never append.
  const mirrored = mirrorSubagentInteractionEvent(input.event, {
    ...input.interactionOrigin,
    parentSessionId: this.sessionId,
  });
  if (mirrored === undefined) return;
  await this.notifyEventSinks(mirrored, { ...traceContext, sessionId: this.sessionId });
}

/**
 * Seam three for external child runtimes: mint the child runtime's **outward-interaction** ports.
 *
 * The child runtime's ledger identity (the child sessionId) is not an identity a protocol client can answer. The dwf actor and the legacy
 * workflow child used to take `providerRuntimeHeadersPort` / `permissionBroker` straight from `appOptions`,
 * then asked the desktop with a `sess_dwf-...` id; `requireSession` on the desktop's reply path threw, the response never went out, and the
 * child agent hung forever before its first model request (8 child agents, 80 minutes, zero events). The core built-in subagent got around it then with
 * two private wrappers - three assembly sites, two wrong and one right, proving that rules scattered across call sites always drift.
 *
 * The fix: derivation converges into `deriveChildClientPorts`, callable only by the **parent runtime** - `parentSessionId`
 * is filled by the parent itself, so no caller can supply a wrong value. Any assembly that constructs a child runtime outside the class (dwf actor, legacy
 * workflow child) must take its ports here.
 */
export function createChildClientPorts(
  this: AgentRuntimeInternal,
  context: ChildClientPortsContext,
): ClientFacingPorts {
  return deriveChildClientPorts(
    {
      ...(this.permissionBroker === undefined ? {} : { permissionBroker: this.permissionBroker }),
      ...(this.providerRuntimeHeadersPort === undefined
        ? {}
        : { providerRuntimeHeadersPort: this.providerRuntimeHeadersPort }),
    },
    { ...context, parentSessionId: this.sessionId },
  );
}

export function getContextBuilder(this: AgentRuntimeInternal): ContextBuilder {
  if (!this.contextBuilder) {
    this.contextBuilder = this.createContextBuilderFromSnapshot(
      this.createConfigOnlyContextSnapshot(this.workingDirectory),
      undefined,
      { persistEnvInfo: false },
    );
  }
  // This getter can only offer the synchronous preview builder; it must not initialize messageHistory.
  // Otherwise the first turn's executeTurn would skip the async context-source resolution and lose the real workspace context.
  return this.contextBuilder;
}

export function getPendingPermissionRequests(
  this: AgentRuntimeInternal,
): PermissionBrokerRequest[] {
  if (!isInspectablePermissionBroker(this.permissionBroker)) return [];
  return this.permissionBroker.listPendingRequests();
}

export async function getProjection(this: AgentRuntimeInternal): Promise<SessionProjection> {
  return this.rebuildProjection();
}

export function getSessionId(this: AgentRuntimeInternal): SessionId {
  return this.sessionId;
}

function filterRuntimeVisibleTools(
  this: AgentRuntimeInternal,
  tools: ModelToolContract[],
): ModelToolContract[] {
  const visibleTools = filterEmbeddedSearchRuntimeVisibleTools(this, tools);
  // provider-visible tool order belongs to the final output boundary; the toolset decides only the visible tool set.
  return orderProviderVisibleToolContracts(visibleTools);
}

function shouldExposeWebSearch(this: AgentRuntimeInternal, model?: Model): boolean {
  // Model-free calls enumerate only the complete registry, for persistence and UI metadata; real execution always passes the
  // current Active Model and reads only its frozen complete-capability facts.
  if (!model) return true;
  return model.properties.supportsNativeWebSearch;
}

import { resolveExecutionState } from "@spark/shared";
