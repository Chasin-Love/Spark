// ============================================================
// WebSearch Tool
// ============================================================

import {
  CoreErrorType,
  WEBSEARCH_PROVIDER_NATIVE_SPEC,
  WEBSEARCH_TOOL_CONTRACT,
  WEB_SEARCH_BUDGET_EXHAUSTED_ERROR_CODE,
  WebSearchInputJsonSchema,
  WebSearchInputSchema,
  WebSearchOutputJsonSchema,
  WebSearchOutputSchema,
  createCoreError,
  runWithModelInvocationContext,
  toWebSearchProviderNativeArgs,
  type ModelStreamEvent,
  type ModelTextResult,
  type ModelToolCall,
  type ModelUsage,
  type ModelToolContract,
  type WebSearchInput,
  type WebSearchOutput,
} from "@spark/contracts";
import type {
  ToolEntry,
  ToolHandler,
  ToolHandlerFailure,
  ToolInputValidationResult,
} from "../types.js";
import { auxiliaryModelOptions } from "../../model/auxiliary-model-options.js";
import { buildWebSearchOutput, formatWebSearchModelContent } from "./websearch-results.js";
import { webSearchTraceFromContext } from "./websearch-support.js";

const WEBSEARCH_TOOL_NAME = "WebSearch";
const PROVIDER_WEBSEARCH_TOOL_NAME = "web_search";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_USES = 8;
const WEBSEARCH_DOMAIN_FILTER_CONFLICT_ERROR_CODE = 2;

// The current month is not written into the description: the model learns the month from the session's current date; the description stays byte-stable so a month rollover does not invalidate the tools cache.
const WEBSEARCH_PROVIDER_DESCRIPTION = [
  "Search the web. Returns result blocks with titles and URLs. US-only.",
  "",
  "- The current month is (provided in the conversation below) — use this when searching for recent information.",
  "- `allowed_domains` / `blocked_domains` filter results.",
  '- After answering from results, end with a "Sources:" list of the URLs you used as markdown links.',
].join("\n");

const webSearchHandler: ToolHandler<WebSearchInput, WebSearchOutput | ToolHandlerFailure> = async (input, context) => {
  // Hook-rewritten input no longer passes validateInput; the same check rejects it once more here.
  const invalid = validateWebSearchInput(input);
  if (!invalid.result) return invalid;
  const startedAt = Date.now();
  const model = context.model;

  if (!model) {
    throw createCoreError(CoreErrorType.ConfigurationError, "Model is required for WebSearch", {
      context: { toolCallId: context.toolCallId, toolName: WEBSEARCH_TOOL_NAME },
      recoverable: false,
    });
  }

  if (!model.properties.supportsNativeWebSearch) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "Current model does not support native WebSearch",
      {
        context: { toolCallId: context.toolCallId, toolName: WEBSEARCH_TOOL_NAME },
        recoverable: true,
      },
    );
  }

  // The per-ask budget of a dynamic-workflow subagent (docs: execution-engine.md "Search budget").
  // Cause: a degraded model in a long turn keeps firing WebSearch (measured: one subagent, ~2000 calls in 77 minutes,
  // queries degrading into meaningless words), while the loop by design does not cap tool calls - nothing would stop it.
  // The debit sits after capability validation, before the request: an over-budget call issues no internal model request; the port debits synchronously,
  // so a batch of parallel calls counts exactly. A failure, not a normal result, is returned: the output schema has no field to carry a refusal,
  // and tool_usage's error count makes a budget hit observable with no new event.
  const charge = context.webSearchBudget?.charge();
  if (charge?.kind === "exhausted") {
    return {
      result: false,
      errorCode: WEB_SEARCH_BUDGET_EXHAUSTED_ERROR_CODE,
      message: charge.message,
    } satisfies ToolHandlerFailure;
  }

  const request: Parameters<typeof model.streamText>[0] = {
    messages: [
      {
        role: "system",
        content: "You are an assistant for performing a web search tool use.",
      },
      {
        role: "user",
        content: `Perform a web search for the query: ${input.query}`,
      },
    ],
    tools: [createProviderNativeWebSearchContract(input)],
    // BigModel's Anthropic-compatible endpoint rejects a named forced web_search tool_choice (1210).
    // Automatic selection is kept here, relying on the single-tool request and the prompt to trigger provider-native search.
    options: {
      ...auxiliaryModelOptions(model),
      maxOutputTokens: Math.min(4096, model.optionSpecs.maxOutputTokens.max),
    },
    abortSignal: context.abortSignal,
  };

  // BigModel's Anthropic-compatible endpoint's non-streaming JSON returns provider-internal
  // web_search results as an assistant-side bare tool_result, and the AI SDK throws
  // Invalid JSON response at the schema-validation stage. Going streaming reuses the existing SSE compat.
  const result = await collectWebSearchStreamResult({
    events: runWithModelInvocationContext(
      {
        metadata: {
          traceId: context.traceId,
          sessionId: context.sessionId,
          turnId: context.turnId,
          toolCallId: context.toolCallId,
          toolName: WEBSEARCH_TOOL_NAME,
          querySource: "web_search_tool",
        },
        modelCall: { operation: "web_search" },
        // statusSink is not set here: the context.model handed over by the executor already carries the default session-event outlet.
        traceContext: webSearchTraceFromContext(context),
      },
      () => model.streamText(request),
    ),
  });

  return buildWebSearchOutput(input, result, startedAt);
};

/**
 * Fix reason: giving both domains was previously expressed only by the runtime schema's refine; the handler did not parse the input and the request went to the
 * provider as-is, with no local error. The rule and wording are in 13-websearch.md; both arrays non-empty counts as both given.
 */
function validateWebSearchInput(input: unknown): ToolInputValidationResult {
  const { allowed_domains: allowed, blocked_domains: blocked } = (input ?? {}) as {
    allowed_domains?: unknown;
    blocked_domains?: unknown;
  };
  if (!Array.isArray(allowed) || !Array.isArray(blocked) || !allowed.length || !blocked.length) {
    return { result: true };
  }
  return {
    result: false,
    errorCode: WEBSEARCH_DOMAIN_FILTER_CONFLICT_ERROR_CODE,
    message: "Error: Cannot specify both allowed_domains and blocked_domains in the same request",
  };
}

export const webSearchToolEntry: ToolEntry = {
  ...WEBSEARCH_TOOL_CONTRACT,
  providerNative: undefined,
  metadata: {
    name: WEBSEARCH_TOOL_NAME,
    searchHint: "search the web for current information",
    description: WEBSEARCH_PROVIDER_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxOutputBytes: 20_000,
    sideEffectScope: "network",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: webSearchHandler as ToolHandler,
  validateInput: validateWebSearchInput,
  formatModelContent: formatWebSearchModelContent,
  inputSchema: WebSearchInputJsonSchema,
  outputSchema: WebSearchOutputJsonSchema,
  runtimeInputSchema: WebSearchInputSchema,
  runtimeOutputSchema: WebSearchOutputSchema,
};

function createProviderNativeWebSearchContract(input: WebSearchInput): ModelToolContract {
  return {
    name: PROVIDER_WEBSEARCH_TOOL_NAME,
    capability: "web_search",
    description: "Provider-native web search used internally by the WebSearch tool",
    executionMode: "providerNative",
    providerNative: {
      ...WEBSEARCH_PROVIDER_NATIVE_SPEC,
      args: toWebSearchProviderNativeArgs(input, {
        maxUses: DEFAULT_MAX_USES,
      }),
    },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
      },
      required: ["query"],
    },
    outputSchema: { type: "object" },
  };
}

async function collectWebSearchStreamResult(input: {
  events: AsyncIterable<ModelStreamEvent>;
}): Promise<ModelTextResult> {
  let text = "";
  let finishReason = "unknown";
  let providerMetadata: Record<string, unknown> | undefined;
  let usage: ModelUsage = {};
  const toolCalls: ModelToolCall[] = [];

  for await (const event of input.events) {
    switch (event.type) {
      case "text_delta":
        text += event.text;
        break;
      case "tool_call":
        toolCalls.push(event.toolCall);
        break;
      case "finish":
        finishReason = event.finishReason;
        usage = event.usage;
        providerMetadata = event.providerMetadata;
        break;
      case "error":
        throw normalizeStreamError(event.error);
    }
  }

  return {
    finishReason,
    providerMetadata,
    text,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage,
  };
}

function normalizeStreamError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }

  return createCoreError(CoreErrorType.ModelError, "WebSearch stream failed", {
    context: { error },
    recoverable: true,
  });
}
