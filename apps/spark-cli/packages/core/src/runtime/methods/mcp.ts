import {
  getCapturedSparkCuaBrokerCredentials,
  SPARK_CUA_OFFICIAL_MCP_NAMESPACE_NAME,
  SPARK_CUA_OFFICIAL_PLUGIN_ID,
  SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  SPARK_PLUGIN_ID_ENV_KEY,
} from "@spark/shared";
import { createToolRegistry, registerMcpTools, traceContextToLogContext } from "../deps.js";
import type {
  McpConnectionSnapshot,
  McpPort,
  McpServerConfig,
  Model,
  TraceContext,
} from "../deps.js";
import type { AgentRuntimeInternal, McpServerStatusFacts } from "../internal.js";
import type { AgentRuntimeConfig } from "../types.js";
import {
  classifyServer,
  mcpUnavailableReason,
  type McpServerClass,
  type McpSession,
  type McpSessionView,
} from "../../mcp/runtime/session.js";
import { selectMcpTools, SPARK_CUA_CANONICAL_MODEL_PREFIX } from "../../mcp/index.js";
import { isMcpToolName, MCP_TOOL_NAME_PREFIX, toModelVisibleMcpNamePart } from "../../mcp/name.js";
import type { McpServerWaitPort, ToolEntry } from "../../tool/types.js";
import { resolveToolSearchMode } from "../../tool/search/exposure.js";
import { collectToolSearchHistory } from "../../tool/search/history.js";
import { sanitizeMcpDiagnostic } from "../../tool/search/mcp-diagnostics.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { ToolSearchExecutionContext, WaitForMcpServersOutput } from "@spark/contracts";
import {
  WAIT_FOR_MCP_SERVERS_TOOL_NAME,
  resolveMcpToolVisibility,
  type McpToolDefinition,
  type McpServerToolSnapshot,
  type PluginReferenceCatalog,
} from "@spark/contracts";

/** The upper bound for WaitForMcpServers targets to leave the connecting state.*/
const MCP_SERVER_WAIT_MS = 5_000;
/** The budget for the first connect of the server that owns an unregistered MCP tool; calls within the same assistant reply share it.*/
const MCP_PENDING_TOOL_WAIT_MS = 10_000;
/** The cap on per-reply entries recording used budget; the oldest entry is deleted past the cap.*/
const MCP_PENDING_TOOL_WAIT_RESPONSE_LIMIT = 50;

export async function refreshWorkspaceTrustAdmission(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  try {
    await runtime.mcpPort?.refreshWorkspaceTrustAdmission?.();
  } catch (error) {
    // A failure to publish the hint must not block ordinary chat; execution permission is still checked independently by the MCP gate.
    runtime.logger?.warn("MCP trust admission publication failed", {
      ...traceContextToLogContext(traceContext),
      event: "mcp.trust.admission.failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Only a server carrying both the resolver-injected official plugin id and this process's private authority may share
 * Computer Use project authorization. The server name, tool names and manifest env can all be forged by third parties and cannot individually serve as a basis for trust.
 */
export function computeOfficialCuaServerNames(
  servers: Record<string, McpServerConfig>,
  trustedServerNames: ReadonlySet<string>,
): Set<string> {
  const expectedAuthority = getCapturedSparkCuaBrokerCredentials().pluginAuthority;
  const names = new Set<string>();
  if (!expectedAuthority) return names;

  for (const [name, config] of Object.entries(servers)) {
    if (!trustedServerNames.has(name)) continue;
    if (config.type !== "stdio") continue;
    if (
      config.env?.[SPARK_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase() !==
        SPARK_CUA_OFFICIAL_PLUGIN_ID ||
      config.env?.[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]?.trim() !== expectedAuthority
    ) {
      continue;
    }
    names.add(name);
  }
  return names;
}

export function startMcpStartup(
  this: AgentRuntimeInternal,
  _traceContext: TraceContext,
): Promise<McpConnectionSnapshot> | undefined {
  return this.mcpSession?.start();
}

export async function initializeMcp(
  this: AgentRuntimeInternal,
  traceContext: TraceContext,
  options: { background?: boolean } = {},
): Promise<McpSessionView | undefined> {
  const session = this.mcpSession;
  const port = this.mcpPort;
  if (!session || !port) return;
  // The admission read of the first input happens with the first initialization; before the fix, switching to a per-step prepared view dropped this read,
  // so the workspace pending-review hint only appeared on the second input. Later reads are triggered by real new input from turn / steering.
  if (!this.mcpTrustAdmissionRead) {
    this.mcpTrustAdmissionRead = true;
    await refreshWorkspaceTrustAdmission(this, traceContext);
  }
  await session.prepare(options.background === true);
  if (this.shuttingDown) return;
  const view = session.read();
  this.mcpServerStatusFacts = computeMcpServerStatusFacts(view.configuration, view.servers);
  const officialCuaServerNames = computeOfficialCuaServerNames(
    view.configuration.servers ?? {},
    new Set(view.configuration.trustedOfficialCuaServerNames ?? []),
  );
  const admitted = new Set(
    [
      ...selectMcpTools(view.tools, {
        allowedTools: this.config.toolAllowlist,
        disallowedTools: this.config.toolDisallowlist,
        officialCuaServerNames,
      }),
    ].map((tool) => tool.name),
  );
  const deniedTools = [...selectMcpTools(view.tools, { officialCuaServerNames })]
    .map((tool) => tool.name)
    .filter((name) => !admitted.has(name));
  if (deniedTools.length) this.mcpServerStatusFacts.deniedTools = deniedTools;
  const signature = mcpToolsSignature(view.tools);
  if (signature === this.mcpToolsSignature) return view;
  for (const name of this.registeredMcpToolNames ?? []) this.registry.unregister(name);
  this.registeredMcpToolNames = registerMcpTools(
    this.registry,
    port,
    view.tools,
    mcpToolRegistration(this, session, officialCuaServerNames),
  );
  for (const name of this.registeredMcpToolNames) {
    const serverName = this.registry.get(name)?.metadata.mcpPresentation?.serverName;
    if (serverName) this.offeredMcpTools.set(name, serverName);
  }
  this.mcpToolsSignature = signature;
  this.invalidateToolCache();
  this.logger?.info("MCP tool snapshot applied", {
    ...traceContextToLogContext(traceContext),
    event: "mcp.tools.snapshot_applied",
    module: "core.runtime",
    registeredToolCount: this.registeredMcpToolNames.length,
    serverCount: Object.keys(view.servers).length,
    status: "completed",
  });
  return view;
}

/**
 * Classify each server in config order. The pool registers connecting records synchronously at startup,
 * so no record means the lease was released or never started, and it is not reported to the model.
 */
function computeMcpServerStatusFacts(
  mcp: AgentRuntimeConfig["mcp"],
  snapshot: Record<string, McpServerToolSnapshot>,
): McpServerStatusFacts {
  const facts: McpServerStatusFacts = { pending: [], needsAuth: [], failed: [], sources: {} };
  for (const name of new Set([...Object.keys(mcp?.servers ?? {}), ...Object.keys(snapshot)])) {
    const status = snapshot[name]?.status;
    const serverClass = classifyServer(mcp ?? {}, name, status);
    facts.sources[name] = serverClass;
    // Background recovery is still pending; a failure promise like 'the next user message will retry' must not be produced.
    if (serverClass === "pending") facts.pending.push(name);
    else if (serverClass === "needs_auth") facts.needsAuth.push(name);
    else if (serverClass === "failed" && status)
      // Comparison and display use the same diagnostic fact, so control-character differences do not trigger duplicate announcements of identical content.
      facts.failed.push({
        name: sanitizeMcpDiagnostic(name),
        ...(status.errorCode === undefined
          ? {}
          : { errorCode: sanitizeMcpDiagnostic(status.errorCode) }),
        ...(status.error === undefined ? {} : { error: sanitizeMcpDiagnostic(status.error) }),
      });
  }
  return facts;
}

/** Step registration and late execution-time resolution share one admission: name, allow/deny, official CUA determination and live execution-time resolution.*/
function mcpToolRegistration(
  runtime: AgentRuntimeInternal,
  session: McpSession,
  officialCuaServerNames: ReadonlySet<string>,
) {
  return {
    allowedTools: runtime.config.toolAllowlist,
    disallowedTools: runtime.config.toolDisallowlist,
    officialCuaServerNames,
    pluginIdByServerName: buildPluginIdByServerName(runtime.config.pluginReferenceCatalog),
    resolveLiveDescriptor: (descriptor: McpToolDefinition, signal?: AbortSignal) =>
      session.resolve(descriptor, signal),
  };
}

/**
 * The reason suffix on the unregistered-tool error. When the main agent's current request supplied WaitForMcpServers and the owning server is still connecting,
 * it suggests waiting first; otherwise it explains the owning server's current state only for MCP tools this session has offered, and other names keep the original error.
 * Before the fix the model only saw "No such tool available" and could not tell a disconnected server from a retired tool.
 */
export function describeUnavailableMcpTool(
  runtime: AgentRuntimeInternal,
  toolName: string,
  model?: Model,
): string {
  const view = runtime.mcpSession?.read();
  if (!view) return "";
  const connecting =
    runtime.config.taskType !== "subagent_child" && isMcpServerWaitOffered(runtime, model)
      ? findServersOfTool(view, toolName).find(
          (name) =>
            classifyServer(view.configuration, name, view.servers[name]?.status) === "pending",
        )
      : undefined;
  if (connecting)
    return `. The MCP server '${connecting}' is still connecting. Call ${WAIT_FOR_MCP_SERVERS_TOOL_NAME} to wait for it, then try again.`;
  const serverName = runtime.offeredMcpTools.get(toolName);
  if (!serverName) return "";
  return `. ${mcpUnavailableReason(
    classifyServer(view.configuration, serverName, view.servers[serverName]?.status),
    serverName,
  )}`;
}

/**
 * Whether WaitForMcpServers enters the tool list. When ToolSearch is available the announcement explains the connecting servers and it is not offered;
 * otherwise it is offered when this step's state fact has a pending entry, or the main agent's request has already sent it (latched).
 * The state fact refreshes only during ordinary step preparation, so retries and continuations see the same list.
 */
export function isMcpServerWaitOffered(runtime: AgentRuntimeInternal, model?: Model): boolean {
  // The tool list (allowlist) may not have registered it; when unregistered, the error suffix must not lead the model to call it.
  if (!runtime.registry.has(WAIT_FOR_MCP_SERVERS_TOOL_NAME)) return false;
  if (model && resolveToolSearchMode(model, runtime.config.toolSearch?.mode) !== "off")
    return false;
  return runtime.mcpServerWaitDeclared || (runtime.mcpServerStatusFacts?.pending.length ?? 0) > 0;
}

/**
 * Latched once the main agent's ordinary request has sent WaitForMcpServers: after the server connects the tool list does not change and the cache prefix stays.
 * Sub-agents do not latch; they decide from their own pending state only.
 */
export function latchMcpServerWait(
  runtime: AgentRuntimeInternal,
  tools: readonly { name: string }[],
): void {
  if (runtime.config.taskType === "subagent_child") return;
  if (tools.some((tool) => tool.name === WAIT_FOR_MCP_SERVERS_TOOL_NAME))
    runtime.mcpServerWaitDeclared = true;
}

function mcpServerNames(view: McpSessionView): string[] {
  return [
    ...new Set([...Object.keys(view.configuration.servers ?? {}), ...Object.keys(view.servers)]),
  ];
}

/** The server segment in the canonical-name prefix of official CUA tools; connection record names carry the plugin namespace.*/
const OFFICIAL_CUA_MODEL_SERVER_PART = SPARK_CUA_CANONICAL_MODEL_PREFIX.slice(
  MCP_TOOL_NAME_PREFIX.length,
  -"__".length,
);

/** Match by config name or model-visible name; official CUA also accepts the server segment of the canonical name.*/
function matchesMcpServerName(serverName: string, requested: string): boolean {
  const part = toModelVisibleMcpNamePart(requested);
  return (
    serverName === requested ||
    toModelVisibleMcpNamePart(serverName) === part ||
    (serverName === SPARK_CUA_OFFICIAL_MCP_NAMESPACE_NAME &&
      part === OFFICIAL_CUA_MODEL_SERVER_PART)
  );
}

/** The connection record name for the server segment in a tool name (model-visible names contain no "__").*/
function findServersOfTool(view: McpSessionView, toolName: string): string[] {
  if (!isMcpToolName(toolName)) return [];
  const part = toolName.slice(MCP_TOOL_NAME_PREFIX.length).split("__")[0];
  if (!part) return [];
  return Object.keys(view.servers).filter((name) => matchesMcpServerName(name, part));
}

/**
 * The WaitForMcpServers port. Target: match by name when names are passed; otherwise take all pending, and with none pending take all failed
 * servers. Wait only for targets still connecting (<=5 s); do not start connections or authorization; group by the current classification afterwards.
 */
export function createMcpServerWaitPort(runtime: AgentRuntimeInternal): McpServerWaitPort {
  return {
    async waitForServers(servers, signal): Promise<WaitForMcpServersOutput> {
      const initial = runtime.mcpSession?.read();
      const classOf = (view: McpSessionView | undefined, name: string) =>
        view ? classifyServer(view.configuration, name, view.servers[name]?.status) : "absent";
      const names = initial ? mcpServerNames(initial) : [];
      const requested = servers?.length ? servers : undefined;
      const pending = names.filter((name) => classOf(initial, name) === "pending");
      const targets = requested
        ? names.filter((name) => requested.some((value) => matchesMcpServerName(name, value)))
        : pending.length
          ? pending
          : names.filter((name) => classOf(initial, name) === "failed");
      const startedAt = Date.now();
      await Promise.all(
        targets
          .filter((name) => pending.includes(name))
          .map((name) =>
            runtime.mcpPort?.waitForServer?.(name, { timeoutMs: MCP_SERVER_WAIT_MS, signal }),
          ),
      );
      const view = runtime.mcpSession?.read();
      const result: Omit<WaitForMcpServersOutput, "ready" | "isError"> = {
        connected: [],
        failed: [],
        stillPending: [],
        needsAuth: [],
        disabled: [],
        unknown: [],
      };
      const groupOf = {
        connected: result.connected,
        pending: result.stillPending,
        needs_auth: result.needsAuth,
        disabled: result.disabled,
        not_configured: result.unknown,
        // Configured servers with no connection record are grouped as failed.
        absent: result.failed,
        failed: result.failed,
      } satisfies Record<McpServerClass, string[]>;
      for (const name of targets) groupOf[classOf(view, name)].push(name);
      for (const value of requested ?? [])
        if (!targets.some((name) => matchesMcpServerName(name, value))) result.unknown.push(value);
      const ready =
        result.stillPending.length +
          result.failed.length +
          result.needsAuth.length +
          result.disabled.length +
          result.unknown.length ===
        0;
      runtime.logger?.debug("WaitForMcpServers finished", {
        event: "mcp.server_wait.completed",
        module: "core.runtime",
        waitedMs: Date.now() - startedAt,
        ready,
        targetCount: targets.length,
        pendingCount: result.stillPending.length,
        failedCount: result.failed.length,
      });
      return { ready, ...result, isError: !ready };
    },
  };
}

/**
 * An MCP tool this step's registry lacks: return directly when the newest view already offers it (the server connected after the step). When the owning server is still
 * in its first connect (no catalog yet), wait for it: calls in the same reply share a 10-second budget; if one wait spends the full budget with no tool, this
 * connection is marked exhausted and is not waited for again. A recovering server keeps its catalog and is not waited for.
 */
export async function resolveUnregisteredMcpTool(
  runtime: AgentRuntimeInternal,
  toolName: string,
  options: { signal?: AbortSignal; responseId?: string },
): Promise<ToolEntry | undefined> {
  const session = runtime.mcpSession;
  const port = runtime.mcpPort;
  if (!session || !port || !isMcpToolName(toolName)) return undefined;
  const found = createLiveMcpToolEntry(runtime, session, port, toolName);
  if (found || !port.waitForServer) return found;
  const waiting = firstConnectionServers(runtime, session.read(), toolName);
  const { responseId } = options;
  const used = responseId ? (runtime.mcpPendingToolWaitByResponse.get(responseId) ?? 0) : 0;
  const budget = MCP_PENDING_TOOL_WAIT_MS - used;
  if (!waiting.length || budget <= 0) return undefined;
  const startedAt = Date.now();
  try {
    const results = await Promise.all(
      waiting.map(([name]) =>
        port.waitForServer!(name, { timeoutMs: budget, signal: options.signal }),
      ),
    );
    const entry = createLiveMcpToolEntry(runtime, session, port, toolName);
    // Whether the wait ran full is judged from its result: the timer truncates to milliseconds, so the wall clock can be 1 ms short.
    if (!entry && budget === MCP_PENDING_TOOL_WAIT_MS) {
      const servers = session.read().servers;
      waiting.forEach(([name, episode], index) => {
        if (results[index]?.timedOut && servers[name]?.status.updatedAt === episode)
          runtime.mcpPendingToolWaitExhausted.set(name, episode);
      });
    }
    return entry;
  } finally {
    if (responseId) recordPendingToolWait(runtime, responseId, used + Date.now() - startedAt);
  }
}

function createLiveMcpToolEntry(
  runtime: AgentRuntimeInternal,
  session: McpSession,
  port: McpPort,
  toolName: string,
): ToolEntry | undefined {
  // The temporary registry is only for this lookup; it does not replace the step's registry or change the records of offered tools.
  const view = session.read();
  const registry = createToolRegistry();
  registerMcpTools(
    registry,
    port,
    view.tools,
    mcpToolRegistration(
      runtime,
      session,
      computeOfficialCuaServerNames(
        view.configuration.servers ?? {},
        new Set(view.configuration.trustedOfficialCuaServerNames ?? []),
      ),
    ),
  );
  return registry.get(toolName);
}

/**
 * Servers still in their first connect whose wait is not exhausted, with this connection's identifier (the connecting state's updatedAt: recreated each time a connect starts,
 * updated while connecting only when the authorization link is published, and by then it is already classified needs_auth). No catalog means first connect: a recovering connection keeps its catalog.
 */
function firstConnectionServers(
  runtime: AgentRuntimeInternal,
  view: McpSessionView,
  toolName: string,
): Array<[name: string, episode: string]> {
  return findServersOfTool(view, toolName).flatMap((name): Array<[string, string]> => {
    const row = view.servers[name];
    return row &&
      row.tools === undefined &&
      classifyServer(view.configuration, name, row.status) === "pending" &&
      runtime.mcpPendingToolWaitExhausted.get(name) !== row.status.updatedAt
      ? [[name, row.status.updatedAt]]
      : [];
  });
}

function recordPendingToolWait(
  runtime: AgentRuntimeInternal,
  responseId: string,
  usedMs: number,
): void {
  const waits = runtime.mcpPendingToolWaitByResponse;
  // Map iterates in insertion order: reinserting makes this reply the newest, and the oldest reply is deleted past the cap.
  waits.delete(responseId);
  waits.set(responseId, usedMs);
  for (const oldest of waits.keys()) {
    if (waits.size <= MCP_PENDING_TOOL_WAIT_RESPONSE_LIMIT) break;
    waits.delete(oldest);
  }
}

/** Live search creates only a temporary projection; it does not replace the batch registry being executed.*/
export function createLiveToolSearchContext(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  context: ToolSearchExecutionContext,
): Pick<ToolSearchExecutionContext, "readLatest" | "waitForPending"> {
  const managed = new Set(runtime.registeredMcpToolNames);
  const resident = context.catalog.filter((tool) => !managed.has(tool.name));
  const { preCompactDiscoveredTools } = collectToolSearchHistory(state.turnRequestState.entries);
  return {
    readLatest: () => {
      const view = runtime.mcpSession?.read();
      const selected = selectMcpTools(view?.tools ?? [], {
        allowedTools: runtime.config.toolAllowlist,
        disallowedTools: [
          ...(runtime.config.toolDisallowlist ?? []),
          ...(state.toolDisallowlist ?? []),
        ],
        officialCuaServerNames: computeOfficialCuaServerNames(
          view?.configuration.servers ?? {},
          new Set(view?.configuration.trustedOfficialCuaServerNames ?? []),
        ),
      });
      const catalog = [...selected]
        .filter(({ descriptor }) => resolveMcpToolVisibility(descriptor).includes("model"))
        .map(({ name, aliases, descriptor }) => ({
          name,
          aliases,
          description: descriptor.description,
          searchHint: descriptor.searchHint,
          mcp: { serverName: descriptor.serverName, toolName: descriptor.toolName },
          deferred:
            descriptor.alwaysLoad !== true &&
            !(context.mode === "local" && preCompactDiscoveredTools.has(name)),
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
      const facts = computeMcpServerStatusFacts(view?.configuration, view?.servers ?? {});
      return {
        catalog: state.automationCreateLimitReached ? [] : [...resident, ...catalog],
        pending: facts.pending,
        failed: facts.failed,
      };
    },
    waitForPending: async (servers, timeoutMs, signal) => {
      await Promise.all(
        servers.map((name) => runtime.mcpPort?.waitForServer?.(name, { timeoutMs, signal })),
      );
    },
  };
}

/**
 * server name -> plugin stable id. A disabled plugin's mcpServerNames in the catalog is empty, so it never participates;
 * conflicting same-name plugins have distinct server names (with plugin-name prefixes), so no extra dedup is needed.
 */
function buildPluginIdByServerName(
  catalog: PluginReferenceCatalog | undefined,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const plugin of catalog?.plugins ?? []) {
    for (const serverName of plugin.mcpServerNames) map.set(serverName, plugin.pluginId);
  }
  return map;
}

function mcpToolsSignature(descriptors: readonly McpToolDefinition[]): string {
  return (
    descriptors
      // Schema, permission-annotation and exposure-policy changes with an unchanged name must also replace the definition.
      .map((tool) => JSON.stringify(tool))
      .sort()
      .join("\n")
  );
}
