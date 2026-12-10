// Turn-start injection of the plugin_reference reminder.
// Contract: parse the canonical text -> freeze the catalog ->
// intersect with the live Skill/MCP/Subagent inventory -> generate this turn's model-only reminder.
// Failure semantics: conversation fails open (no exception blocks the turn); capability injection fails closed (no injection on exception).
import { toMcpToolName } from "../../mcp/index.js";
import {
  buildPluginReferenceReminderBody,
  extractPluginReferences,
  type LivePluginMcpServer,
  type LivePluginSkill,
  type LivePluginSubagent,
} from "../../plugin-reference/index.js";
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";
import type { TurnRequestState } from "./turn-loop-state.js";
import type { McpSessionView } from "../../mcp/runtime/session.js";
import { createMessageId, traceContextToLogContext } from "../deps.js";
import type { TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { currentSkillCatalog } from "./context.js";

function collectLiveMcpServers(
  runtime: AgentRuntimeInternal,
  view: McpSessionView | undefined,
  toolDisallowlist: readonly string[] | undefined,
): LivePluginMcpServer[] {
  if (!view) return [];
  // Shares the ordinary step's snapshot with this tool projection; references neither wait for connections nor read the first-load catalog.
  const registeredToolNames = new Set(runtime.getTools().map((tool) => tool.name));
  // Keeps exactly the same 'full tool name' semantics as the turn-loop's provider tool filtering;
  // a parameterized execution rule does not remove the whole tool from the provider tool table, and the reminder side must not widen the reading.
  const turnDisallowedToolNames = new Set(toolDisallowlist ?? []);
  const providerVisibleToolCounts = new Map<string, number>();
  for (const descriptor of view.tools) {
    // provider-visible = a tool in the current snapshot first passes the Session global allow/disallow registration filter,
    // then this turn's toolDisallowlist. Root cause: looking only at the registry would count an MCP tool that is 'hidden this turn but still globally registered'
    // as visible capability, and the reminder would claim a server the provider cannot actually reach.
    const toolName = toMcpToolName(descriptor);
    if (!registeredToolNames.has(toolName)) continue;
    if (turnDisallowedToolNames.has(toolName)) continue;
    providerVisibleToolCounts.set(
      descriptor.serverName,
      (providerVisibleToolCounts.get(descriptor.serverName) ?? 0) + 1,
    );
  }
  return Object.entries(view.servers).map(([serverName, { status }]) => ({
    serverName,
    connected: status.status === "connected",
    providerVisibleToolCount: providerVisibleToolCounts.get(serverName) ?? 0,
  }));
}

function collectLivePluginSkills(runtime: AgentRuntimeInternal): LivePluginSkill[] {
  const skills: LivePluginSkill[] = [];
  for (const skill of currentSkillCatalog(runtime)?.skills ?? []) {
    if (skill.source !== "plugin") continue;
    if (!skill.pluginName || !skill.qualifiedName) continue;
    skills.push({
      qualifiedName: skill.qualifiedName,
      pluginName: skill.pluginName,
      rootPath: skill.rootPath,
      source: skill.source,
    });
  }
  return skills;
}

function collectLivePluginSubagents(runtime: AgentRuntimeInternal): LivePluginSubagent[] {
  const subagents: LivePluginSubagent[] = [];
  for (const profile of runtime.getAgentDefinitions().activeAgents) {
    const name = profile.name.trim();
    const path = profile.path?.trim();
    // A plugin profile enters config only after bootstrap parses it from Markdown successfully, and it always carries a path.
    // A built-in/inline profile without a path has no provenance to trace, so it is skipped fail-closed.
    if (!name || !path) continue;
    subagents.push({ name, path });
  }
  return subagents;
}

export async function injectPluginReferenceReminderFromTurn(
  this: AgentRuntimeInternal,
  userInput: string,
  traceContext: TraceContext,
  requestState: TurnRequestState,
  mcpView: McpSessionView | undefined,
  toolDisallowlist?: readonly string[],
): Promise<void> {
  // No references is the overwhelming main path: no MCP/skills touched, zero-overhead return.
  const extraction = extractPluginReferences(userInput);
  if (extraction.references.length === 0) {
    if (extraction.invalidCount > 0) {
      this.logger?.debug("Plugin reference parse rejected invalid destinations", {
        ...traceContextToLogContext(traceContext),
        event: "plugin_reference.parse.invalid",
        invalidCount: extraction.invalidCount,
        module: "core.runtime",
      });
    }
    return;
  }

  const startedAt = Date.now();
  try {
    const liveMcpServers = collectLiveMcpServers(this, mcpView, toolDisallowlist);
    const liveSkills = collectLivePluginSkills(this);
    const liveSubagents = collectLivePluginSubagents(this);
    const result = buildPluginReferenceReminderBody({
      references: extraction.references,
      catalog: this.config.pluginReferenceCatalog,
      liveSkills,
      liveMcpServers,
      liveSubagents,
    });
    // Per turn, on the same order as message flow -> must be debug (production no-op), emitting only controlled identifiers and counts.
    this.logger?.debug("Plugin reference reminder resolved", {
      ...traceContextToLogContext(traceContext),
      durationMs: Date.now() - startedAt,
      event: "plugin_reference.reminder.resolved",
      invalidCount: extraction.invalidCount,
      mcpServerCount: result.diagnostics.mcpServerCount,
      module: "core.runtime",
      referenceCount: extraction.references.length,
      resolvedPluginIds: result.diagnostics.resolvedPluginIds,
      skillCount: result.diagnostics.skillCount,
      subagentCount: result.diagnostics.subagentCount,
      skipped: result.diagnostics.skipped,
      truncated: result.diagnostics.truncated || extraction.truncatedCount > 0,
    });
    if (!result.body) return;
    commitTurnRequestEntries(this, requestState, [
      systemReminderAttachmentEntry("plugin_reference", result.body),
    ]);
    // Root cause: writing only the runtime attachment would keep the reminder in a hot session but lose it on cold resume,
    // misaligning the history message sequence and breaking the provider prefix cache. Inject first, then persist verbatim as a model-only notice;
    // generic hydration rebuilds the attachment from the same source, and the UI produces no user bubble.
    await this.persistSyntheticUserNoticeForSession({
      messageID: createMessageId(),
      sessionId: this.sessionId,
      source: "plugin_reference",
      text: result.body,
      traceContext,
    });
  } catch (error) {
    // Conversation fails open: a failed reminder generation does not affect this turn's send; capability injection fails closed: no fallback content is written.
    this.logger?.debug("Plugin reference reminder generation failed", {
      ...traceContextToLogContext(traceContext),
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      event: "plugin_reference.reminder.failed",
      module: "core.runtime",
      referenceCount: extraction.references.length,
    });
  }
}
