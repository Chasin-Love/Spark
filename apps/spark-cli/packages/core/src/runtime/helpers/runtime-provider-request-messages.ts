import { buildToolExposure } from "../../tool/search/exposure.js";
import type { ToolSearchMcpState, ModelToolContract } from "@spark/contracts";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { ToolRegistry } from "../../tool/registry.js";
import type { Model } from "../deps.js";
import type { AgentRuntimeConfig } from "../types.js";
import {
  buildProviderRequestMessages,
  type ProviderRequestMessageProjectionResult,
} from "./provider-request-messages.js";

/** The only verdict on whether this request takes MCS: shared by the provider projection and the system prompt's Harness wording.*/
export function shouldUseMidConversationSystem(
  config: Pick<AgentRuntimeConfig, "midConversationSystem">,
  model: Pick<Model, "properties">,
): boolean {
  return (
    config.midConversationSystem?.mode === "force" || model.properties.supportsMidConversationSystem
  );
}

/** The only derivation from model-request capability to projection parameters.*/
function requestCapabilityProjectionOptions(model: Pick<Model, "requestCapabilities">) {
  const capabilities = model.requestCapabilities;
  return {
    foldRemindersIntoToolResults: capabilities?.foldRemindersIntoToolResults === true,
    dropReasoningOnlyOrBlankAssistants: capabilities?.dropReasoningOnlyOrBlankAssistants === true,
  };
}

type RequestRuntime = {
  readonly mcpServerStatusFacts?: ToolSearchMcpState;
  readonly config: Pick<AgentRuntimeConfig, "midConversationSystem" | "toolSearch">;
};

interface MessageProjectionInput {
  entries: readonly RuntimeMessageEntry[];
  applyCacheControl?: boolean;
  skipCacheWrite?: boolean;
  model: Model;
  loadedToolCallIds?: ReadonlySet<string>;
}

// Bug root cause: when an auxiliary request assembles history and tools separately, it once kept references by model capability while sending tools: [].
// Request preparation must first run one ToolSearch decision over the full-scope catalog, then serve the matching result to the projection and the sender.
export function prepareRuntimeProviderRequest(
  runtime: RequestRuntime,
  input: MessageProjectionInput & {
    tools: readonly ModelToolContract[];
    registry?: Pick<ToolRegistry, "get">;
    prompt?: string;
  },
) {
  const exposure = buildToolExposure({
    model: input.model,
    mode: runtime.config.toolSearch?.mode,
    tools: input.tools,
    registry: input.registry,
    entries: input.entries,
    mcp: runtime.mcpServerStatusFacts,
  });
  const projection = buildRuntimeProviderRequestMessages(runtime, {
    entries:
      input.prompt === undefined
        ? exposure.entries
        : [...exposure.entries, { message: { role: "user", content: input.prompt } }],
    model: input.model,
    loadedToolCallIds: exposure.loadedToolCallIds,
    applyCacheControl: input.applyCacheControl,
    skipCacheWrite: input.skipCacheWrite,
  });
  return {
    request: {
      messages: projection.messages,
      tools: exposure.tools,
      toolSearchEnabled: exposure.context.mode === "native",
    },
    delivery: exposure.delivery,
    projection,
    entries: exposure.entries,
    // The search-result callIDs valid in this request: only Native derives success hints from them.
    loadedToolCallIds: exposure.loadedToolCallIds,
    toolSearch: exposure.context,
    reason: exposure.reason,
  };
}

// Renders messages only, reused by prepared-request record projection and history estimation; tool enablement is not re-guessed.
export function buildRuntimeProviderRequestMessages(
  runtime: RequestRuntime,
  input: MessageProjectionInput,
): ProviderRequestMessageProjectionResult {
  return buildProviderRequestMessages({
    ...input,
    useMidConversationSystem: shouldUseMidConversationSystem(runtime.config, input.model),
    ...requestCapabilityProjectionOptions(input.model),
  });
}
