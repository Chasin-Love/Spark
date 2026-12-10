import { isDeepStrictEqual } from "node:util";
import { compareMcpServerNames } from "./mcp-diagnostics.js";
import { LOCAL_TOOL_SEARCH_DESCRIPTION, renderToolSearchAnnouncement } from "./description.js";
import {
  TOOL_SEARCH_NAME,
  LOCAL_TOOL_SEARCH_NAME,
  DEFERRED_TOOL_CALL_NAME,
  type ToolSearchMode,
  type ResolvedToolSearchMode,
  type Model,
  type ToolSearchMcpState,
  type ModelToolContract,
  type ToolSearchCandidate,
  type ToolSearchExecutionContext,
  type ToolSearchDelivery,
  type ToolSearchRetractionCause,
} from "@spark/contracts";
import type { ToolRegistry } from "../registry.js";
import type { ToolMetadata } from "../types.js";
import type { RuntimeAttachmentEntry, RuntimeMessageEntry } from "../../agent/message-history.js";
import {
  collectToolSearchHistory,
  collectToolSearchDelivery,
  toolReferenceKey,
  projectToolReferences,
} from "./history.js";

export function resolveToolSearchMode(
  model: Model,
  requested: ToolSearchMode = "off",
): ResolvedToolSearchMode {
  // Spark "Lean+": behaves exactly like "local"; the extra tools it defers are chosen in resolveToolSearchCatalog.
  const mode: ToolSearchMode = requested === "local-plus" ? "local" : requested;
  const capability = model.requestCapabilities?.toolSearch;
  if (mode === "off") return "off";
  if (mode === "native") {
    if (!capability?.protocolSupported)
      throw new Error("--toolsearch-mode native requires an Anthropic Messages provider.");
    return "native";
  }
  if (mode === "auto" && capability?.protocolSupported && capability.defaultEnabled)
    return "native";
  if (model.properties.supportsToolCall) return "local";
  if (mode === "local")
    throw new Error("--toolsearch-mode local requires a provider that supports tool calls.");
  return "off";
}

/**
 * Spark "Lean+" (small local models only; chosen by the shared lean decision). These tools stay fully
 * available: the model loads them through LocalToolSearch when it needs one. Cuts about 10k chars from a bare first prompt.
 */
export const LEAN_PLUS_DEFERRED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "AskUserQuestion",
  "Agent",
  "Skill",
  "TodoWrite",
  "WebFetch",
]);

export function isLeanPlusDeferredTool(tool: ModelToolContract, metadata?: ToolMetadata): boolean {
  return (
    LEAN_PLUS_DEFERRED_TOOL_NAMES.has(tool.name) &&
    tool.name !== TOOL_SEARCH_NAME &&
    tool.name !== DEFERRED_TOOL_CALL_NAME &&
    !tool.providerNative &&
    metadata?.alwaysLoad !== true
  );
}

export function isDeferredTool(tool: ModelToolContract, metadata?: ToolMetadata): boolean {
  return (
    tool.name !== TOOL_SEARCH_NAME &&
    tool.name !== DEFERRED_TOOL_CALL_NAME &&
    !tool.providerNative &&
    metadata?.alwaysLoad !== true &&
    (metadata?.shouldDefer === true || metadata?.mcpPresentation !== undefined)
  );
}

/** In-memory state facts: sources / deniedTools serve only to compute revocation reasons, never written into announcement metadata. */
type McpStatusFacts = ToolSearchMcpState & {
  sources?: Readonly<Record<string, string>>;
  deniedTools?: readonly string[];
};

interface ToolExposureInput {
  mcp?: McpStatusFacts;
  model: Model;
  mode?: ToolSearchMode;
  tools: readonly ModelToolContract[];
  registry?: Pick<ToolRegistry, "get">;
  entries: readonly RuntimeMessageEntry[];
}

function resolveToolSearchCatalog(
  input: ToolExposureInput,
  preCompactDiscoveredTools: ReadonlySet<string>,
  hasRetainedDefinitions = false,
) {
  const requestedMode = resolveToolSearchMode(input.model, input.mode);
  let hasConfiguredDeferred = false;
  const catalog: ToolSearchCandidate[] = input.tools
    .filter((tool) => requestedMode === "local" || tool.name !== DEFERRED_TOOL_CALL_NAME)
    .map((tool) => {
      const entry = input.registry?.get(tool.name);
      const metadata = entry?.metadata;
      const configuredDeferred =
        isDeferredTool(tool, metadata) ||
        (input.mode === "local-plus" && isLeanPlusDeferredTool(tool, metadata));
      hasConfiguredDeferred ||= configuredDeferred;
      return {
        name: tool.name,
        aliases: entry?.aliases,
        description: tool.description,
        searchHint: metadata?.searchHint,
        mcp: metadata?.mcpPresentation,
        deferred:
          configuredDeferred &&
          !(requestedMode === "local" && preCompactDiscoveredTools.has(tool.name)),
      };
    });
  const deferred = new Set(catalog.filter((tool) => tool.deferred).map((tool) => tool.name));
  const controlsAvailable =
    catalog.some((tool) => tool.name === TOOL_SEARCH_NAME) &&
    (requestedMode !== "local" || catalog.some((tool) => tool.name === DEFERRED_TOOL_CALL_NAME));
  // After all promotions the control entry is still needed for later catalog changes; Local must not be closed by the remaining deferred count.
  const enabled =
    requestedMode !== "off" &&
    (hasConfiguredDeferred ||
      Boolean(input.mcp?.pending.length) ||
      (requestedMode === "native" && hasRetainedDefinitions)) &&
    controlsAvailable;
  const mode: ResolvedToolSearchMode = enabled ? requestedMode : "off";
  return {
    catalog,
    controlsAvailable,
    deferred,
    enabled,
    requestedMode,
    mode,
    reason: enabled
      ? mode
      : requestedMode === "off"
        ? "provider_disabled"
        : !controlsAvailable
          ? "tool_unavailable"
          : "no_deferred_tools",
  };
}

export function buildToolExposure(input: ToolExposureInput) {
  const { discovered, preCompactDiscoveredTools } = collectToolSearchHistory(input.entries);
  const history = collectToolSearchDelivery(input.entries);
  const { catalog, deferred, enabled, mode, reason, requestedMode } = resolveToolSearchCatalog(
    input,
    preCompactDiscoveredTools,
    history.retained.size > 0,
  );
  const native = resolveToolSearchMode(input.model, input.mode) === "native";
  const delivery: ToolSearchDelivery = { definitions: [], strippedReferences: [] };
  const stripped = new Set(history.stripped.keys());
  if (native) {
    discovered.clear();
    for (const name of preCompactDiscoveredTools) discovered.add(name);
    for (const reference of history.references) {
      const key = toolReferenceKey(reference.toolCallId, reference.toolName);
      if (stripped.has(key)) continue;
      const tool = input.tools.find((tool) => tool.name === reference.toolName);
      if (!tool && !history.retained.has(reference.toolName)) {
        stripped.add(key);
        delivery.strippedReferences.push(reference);
        continue;
      }
      discovered.add(reference.toolName);
    }
  }
  // An MCP record with no references is a standing record; the Map keeps first-record order.
  const resident = [...history.definitions.values()].filter(
    ({ tool, mcp }) => mcp !== undefined && !history.retained.has(tool.name),
  );
  const residentByName = new Map(resident.map((record) => [record.tool.name, record.tool]));
  const tools: ModelToolContract[] = input.tools
    .filter((tool) => {
      if (tool.name === TOOL_SEARCH_NAME) return enabled;
      if (tool.name === DEFERRED_TOOL_CALL_NAME) return mode === "local";
      return (
        mode === "off" ||
        !deferred.has(tool.name) ||
        (mode === "native" && discovered.has(tool.name))
      );
    })
    .map((tool) => {
      const { deferLoading: _previous, ...contract } = tool;
      if (mode === "local" && tool.name === TOOL_SEARCH_NAME)
        return {
          ...contract,
          name: LOCAL_TOOL_SEARCH_NAME,
          description: LOCAL_TOOL_SEARCH_DESCRIPTION,
        };
      if (mode === "native" && deferred.has(tool.name))
        return { ...contract, ...history.retained.get(tool.name)?.tool, deferLoading: true };
      // A standing MCP definition freezes at first delivery. Before the fix, a schema change sent the live definition, changing the bytes of an already-sent tool.
      const frozen = native ? residentByName.get(tool.name) : undefined;
      if (!frozen) return contract;
      const {
        description: _description,
        inputSchema: _inputSchema,
        strict: _strict,
        ...rest
      } = contract;
      return { ...rest, ...frozen };
    });
  if (native) {
    // A departed standing tool goes back after the previous standing tool still in the request, in record order; with none before it, it goes before the first MCP tool.
    // Before the fix a departure vanished from the request and the model could not see the delivered definition; tools still in the registry, merely filtered this turn, are not put back.
    const isMcp = (name: string) =>
      history.definitions.get(name)?.mcp !== undefined ||
      input.registry?.get(name)?.metadata.mcpPresentation !== undefined;
    resident.forEach(({ tool }, index) => {
      if (tools.some((current) => current.name === tool.name) || input.registry?.get(tool.name))
        return;
      let at = -1;
      for (let previous = index - 1; previous >= 0 && at === -1; previous--)
        at = tools.findIndex((current) => current.name === resident[previous]!.tool.name);
      if (at === -1) {
        const first = tools.findIndex((current) => isMcp(current.name));
        at = (first === -1 ? tools.length : first) - 1;
      }
      tools.splice(at + 1, 0, { ...tool });
    });
  }
  if (mode === "native") {
    const insertionIndex = Math.max(tools.length - 1, 0);
    const departed: ModelToolContract[] = [];
    for (const { tool } of history.retained.values())
      if (!tools.some((current) => current.name === tool.name))
        departed.push({ ...tool, deferLoading: true });
    tools.splice(insertionIndex, 0, ...departed);
  }
  if (native) {
    const referenced = new Set(
      history.references
        .filter(
          (reference) => !stripped.has(toolReferenceKey(reference.toolCallId, reference.toolName)),
        )
        .map((reference) => reference.toolName),
    );
    for (const tool of tools) {
      const previous = history.definitions.get(tool.name);
      const mcp = input.registry?.get(tool.name)?.metadata.mcpPresentation;
      // Deferred tools record only referenced definitions; names carried by compact have no reference and do not count as delivered.
      // A standing MCP is recorded only at first appearance; the frozen definition is sent thereafter.
      if (deferred.has(tool.name) ? !referenced.has(tool.name) : !mcp || previous) continue;
      const { name, description, inputSchema, strict } = tool;
      const definition = {
        // JSON drops undefined fields; the same shape is kept on write, avoiding duplicate records of the same definition after cold restore.
        tool: {
          name,
          ...(description === undefined ? {} : { description }),
          inputSchema,
          ...(strict === undefined ? {} : { strict }),
        },
        ...(mcp ? { mcp: { serverName: mcp.serverName, toolName: mcp.toolName } } : {}),
      };
      if (!isDeepStrictEqual(previous, definition)) delivery.definitions.push(definition);
    }
  }
  // Local uses the full catalog, and standing control tools overwrite the original copy with the actually-sent definitions.
  // A sent announcement hides only when request mode is off: that mode is fixed within the session, so hiding never rewrites history bytes as the catalog changes.
  const projection = projectToolReferences(
    input.entries,
    mode,
    mode === "local" ? [...input.tools, ...tools] : tools,
    deferred,
    requestedMode === "off",
    native ? stripped : undefined,
  );
  const context: ToolSearchExecutionContext = { enabled, mode, catalog, discovered };
  return {
    tools,
    ...projection,
    enabled,
    context,
    reason,
    delivery:
      delivery.definitions.length || delivery.strippedReferences.length ? delivery : undefined,
  };
}

// Bug root cause: the announcement generated in the request projection came after the continuation snapshot; restoring the snapshot regenerated it repeatedly, accumulating into the main history.
// The announcement is generated only by normal reminder collection and compact rebuild, after the history is committed and the request snapshot taken.
export function buildToolSearchAnnouncement(
  input: ToolExposureInput,
  compactDiscoveredTools?: ReadonlySet<string>,
): RuntimeAttachmentEntry | undefined {
  // Off needs no announcement or promotion info, keeping the off path free of scanning announcement history.
  if (resolveToolSearchMode(input.model, input.mode) === "off") return undefined;
  // Bug root cause: full metadata disagreed with the incremental body; compact keeping the tail could believe old names were still in context.
  // State restores only from the kept announcement facts; a restore hint does not count as a full listing, and a compressed original listing still needs backfilling.
  const announced = new Set<string>();
  const listed = new Set<string>();
  const retracted = new Set<string>();
  let previousMcp: ToolSearchMcpState | undefined;
  const preCompactDiscoveredTools = new Set(compactDiscoveredTools);
  for (const entry of input.entries) {
    for (const name of entry.metadata?.compactBoundary?.preCompactDiscoveredTools ?? [])
      preCompactDiscoveredTools.add(name);
    const delta = entry.metadata?.toolSearchAnnouncement;
    if (delta) {
      const readded = new Set(delta.readdedNames);
      for (const name of delta.addedNames) {
        announced.add(name);
        retracted.delete(name);
        if (!readded.has(name)) listed.add(name);
      }
      for (const name of delta.removedNames) announced.delete(name);
    }
    // A status-only announcement has no name delta, but status, revocations and restores still count, or the same status replays every step.
    const mcpDelta = entry.metadata?.toolSearchMcpDelta;
    for (const item of mcpDelta?.retractedTools ?? []) retracted.add(item.name);
    for (const name of mcpDelta?.restoredNames ?? []) retracted.delete(name);
    if (mcpDelta?.mcp) previousMcp = mcpDelta.mcp;
  }
  const history = collectToolSearchDelivery(input.entries);
  const { deferred, mode, enabled, controlsAvailable } = resolveToolSearchCatalog(
    input,
    preCompactDiscoveredTools,
    history.retained.size > 0,
  );
  // Bug root cause: announcements were still generated while the control tool was unavailable, then hidden at projection; when the control tool came back, old announcements reappeared,
  // rewriting already-sent history bytes. Now no announcement is generated while the control tool is unavailable.
  if (!controlsAvailable) return undefined;
  const names = enabled ? [...deferred].sort() : [];
  const addedNames = names.filter((name) => !announced.has(name) || !listed.has(name));
  const readdedNames = names.filter((name) => !announced.has(name) && listed.has(name));
  // A deferred tool stays usable after turning alwaysLoad; removals must be checked against the full current-scope catalog.
  const available = new Set(input.tools.map((tool) => tool.name));
  const removedNames = [...announced].filter((name) => !available.has(name)).sort();
  // Which removals are only this-turn hidings can be judged only at generation time: the registry changes later, and the request projection renders from the recorded names.
  const hiddenNames = removedNames.filter((name) => input.registry?.get(name) !== undefined);
  // compact rebuilds only the tool-name context: it writes no MCP status and computes no revocations or restores.
  // Bug root cause: before the fix compact wrote empty pending/failed, and the next normal collection replayed still-standing states as new events.
  const compacting = compactDiscoveredTools !== undefined;
  const mcp: ToolSearchMcpState | undefined =
    input.mcp && !compacting
      ? {
          pending: [...input.mcp.pending].sort(),
          ...(input.mcp.needsAuth?.length ? { needsAuth: [...input.mcp.needsAuth].sort() } : {}),
          failed: [...input.mcp.failed].sort((left, right) =>
            compareMcpServerNames(left.name, right.name),
          ),
        }
      : undefined;
  const retractedTools: Array<{ name: string; cause: ToolSearchRetractionCause }> = [];
  if (!compacting)
    for (const [name, definition] of history.definitions) {
      if (available.has(name) || retracted.has(name)) continue;
      const source = definition.mcp?.serverName;
      const serverClass =
        source && input.mcp?.sources ? (input.mcp.sources[source] ?? "not_configured") : undefined;
      const cause = input.mcp?.deniedTools?.includes(name)
        ? "denied"
        : serverClass === "not_configured" || serverClass === "disabled"
          ? serverClass
          : undefined;
      if (cause) retractedTools.push({ name, cause });
    }
  retractedTools.sort((left, right) => left.name.localeCompare(right.name));
  const restoredNames = compacting
    ? []
    : [...retracted].filter((name) => available.has(name) && !deferred.has(name)).sort();
  // The source index is not a model event; only actually visible connection facts are compared, and internal scope changes are the revocation computation's job.
  const statusChanged =
    mcp !== undefined &&
    (!isDeepStrictEqual(previousMcp?.pending ?? [], mcp.pending) ||
      !isDeepStrictEqual(previousMcp?.needsAuth ?? [], mcp.needsAuth ?? []) ||
      !isDeepStrictEqual(previousMcp?.failed ?? [], mcp.failed));
  if (
    !addedNames.length &&
    !removedNames.length &&
    !statusChanged &&
    !retractedTools.length &&
    !restoredNames.length
  )
    return undefined;
  const delta = { addedNames, removedNames, readdedNames };
  const hasNameChanges = addedNames.length > 0 || removedNames.length > 0;
  const mcpDelta = {
    ...(mcp ? { mcp } : {}),
    ...(retractedTools.length ? { retractedTools } : {}),
    ...(restoredNames.length ? { restoredNames } : {}),
  };
  return {
    kind: "attachment",
    content: renderToolSearchAnnouncement(delta, mode, hiddenNames, mcpDelta),
    metadata: {
      source: "tool_search_announcement",
      // Fix reason: status-only announcements used to write three empty arrays too; old versions re-rendered an empty body from them and errored
      // (System reminder body cannot be empty), leaving the session unable to continue after the downgrade; now written only when names change.
      ...(hasNameChanges ? { toolSearchAnnouncement: delta } : {}),
      ...(hiddenNames.length ? { toolSearchHiddenNames: hiddenNames } : {}),
      toolSearchMcpDelta: mcpDelta,
    },
  };
}
