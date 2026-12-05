// Draft preview: simulates 'the next request' for the queried model by running request preparation on a copy of entries, then producing numbers with the same classification function.
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md section 3.5.
//
// Not done: persistAnnouncements (would persist and promote deferred drafts to immediate persistence), history writes, request sends, hooks,
// environment and Git IO probes, and reminders that consume one-shot state (Memory updates, plan exit, silent turn, todo).
import { countContextPrefixMessages } from "../deps.js";
import type { ContextBuildResult, Model, ModelToolContract, TraceContext } from "../deps.js";
import { buildContextHistoryEntries } from "../methods/context-history-entries.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { buildToolSearchAnnouncement } from "../../tool/search/exposure.js";
import { collectRuntimeAgentListing } from "../helpers/agent-listing.js";
import {
  buildRuntimeModeReminderBody,
  buildRuntimeOutputStyleReminderBody,
} from "../helpers/runtime-reminders.js";
import { prepareRuntimeProviderRequest } from "../helpers/runtime-provider-request-messages.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  baselineCurrentEnvironment,
  buildRequestAnnouncements,
  buildRuntimeContextAnnouncements,
  collectSkillsListing,
  latestAnnouncedEnvironment,
  previewSessionContextAnnouncement,
} from "../methods/context-refresh.js";
import { AUTOMATION_SELF_PAUSE_TOOL_NAME } from "../methods/turn-loop-state.js";
import { classifyContextComposition, type ContextCompositionBreakdown } from "./classifier.js";
import { collectContextCompositionItems } from "./items.js";

export async function previewContextComposition(
  runtime: AgentRuntimeInternal,
  input: { model: Model; traceContext: TraceContext },
): Promise<ContextCompositionBreakdown> {
  const { model, traceContext } = input;
  // Acceptable side effects: the same initialization path as the skill panel (starting MCP, creating memory and gen-ui directories, assembling the prefix in memory) - none persists.
  await runtime.ensureContextInitialized(traceContext, model);
  await runtime.initializeMcp(traceContext);
  const contextResult = buildPreviewContextResult(runtime, model);
  // In an ordinary user turn, CronPauseSelf hides at the request boundary (turn-tool-visibility.ts); the preview treats it as an ordinary turn.
  const tools = runtime
    .getTools(model)
    .filter((tool) => tool.name !== AUTOMATION_SELF_PAUSE_TOOL_NAME);
  const canonical = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const entries = simulateRequestEntries(runtime, {
    contextResult,
    entries: [
      ...buildContextHistoryEntries(contextResult),
      ...canonical.slice(countContextPrefixMessages(canonical)),
    ],
    model,
    tools,
  });
  const prepared = prepareRuntimeProviderRequest(runtime, {
    model,
    tools,
    registry: runtime.getToolRegistry(),
    entries,
    applyCacheControl: true,
  });
  return classifyContextComposition({
    sections: contextResult.sections,
    messages: prepared.request.messages,
    originEntries: prepared.projection.originEntries,
    sourceEntries: prepared.projection.sourceEntries,
    tools: prepared.request.tools,
    ...collectContextCompositionItems(runtime),
  });
}

/**
 * Builds a fresh context prefix for the queried model without writing back to the runtime: no rebuildContextPrefix call,
 * no change to contextBuilder / latestContextBuildResult / history, and envInfo is not written back to config.
 */
function buildPreviewContextResult(
  runtime: AgentRuntimeInternal,
  model: Model,
): ContextBuildResult {
  const snapshot =
    runtime.contextSourceSnapshot ??
    runtime.createConfigOnlyContextSnapshot(runtime.workingDirectory);
  return runtime
    .createContextBuilderFromSnapshot(snapshot, runtime.memoryRoot, {
      memoryIndexContent: runtime.memoryIndexContent,
      model,
      persistEnvInfo: false,
    })
    .build();
}

/** Input attachments and pre-request announcements, in the same order as turn-loop.ts's collectInputAttachments and appendRequestAnnouncements.*/
function simulateRequestEntries(
  runtime: AgentRuntimeInternal,
  input: {
    contextResult: ContextBuildResult;
    entries: RuntimeMessageEntry[];
    model: Model;
    tools: readonly ModelToolContract[];
  },
): RuntimeMessageEntry[] {
  const { contextResult, model, tools } = input;
  const entries = input.entries;
  const outputStyle = runtime.config.outputStyle;
  entries.push(
    ...buildRuntimeContextAnnouncements(runtime, entries, {
      contextResult,
      environment: baselineCurrentEnvironment(runtime, latestAnnouncedEnvironment(entries)),
      model,
      outputStyle,
    }),
  );
  const toolSearch = buildToolSearchAnnouncement({
    model,
    mode: runtime.config.toolSearch?.mode,
    tools,
    registry: runtime.getToolRegistry(),
    entries,
  });
  if (toolSearch) entries.push(toolSearch);
  const agentListing = collectRuntimeAgentListing(runtime, entries, tools);
  if (agentListing) entries.push(agentListing);
  const skillsListing = collectSkillsListing(runtime, entries, tools);
  if (skillsListing) entries.push(skillsListing);
  const modeReminder = buildRuntimeModeReminderBody(
    entries,
    runtime.getMode(),
    runtime.getPlanEnabled(),
  );
  if (modeReminder) entries.push(systemReminderAttachmentEntry("runtime_mode", modeReminder));
  const outputStyleReminder = buildRuntimeOutputStyleReminderBody(outputStyle);
  if (outputStyleReminder)
    entries.push(systemReminderAttachmentEntry("output_style", outputStyleReminder));
  const sessionContext = previewSessionContextAnnouncement(runtime, entries, contextResult);
  entries.push(...buildRequestAnnouncements(runtime, entries, sessionContext, contextResult));
  return entries;
}
