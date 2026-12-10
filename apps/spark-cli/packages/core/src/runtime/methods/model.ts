import { beginLocalTurnPreparation } from "@spark/contracts";
import { runWithModelInvocationContext, traceContextToLogContext } from "../deps.js";
import type {
  ModelReasoningContentBlock,
  ModelTextContentBlock,
  ModelToolCall,
  ModelUsage,
  ToolCallId,
} from "../deps.js";
import {
  buildSuspiciousEmptyDiagnostics,
  createContentFilteredModelResultError,
  finalizeSuspiciousEmptyModelResult,
  isContentFilteredEmptyModelResult,
  isContextExceededFinishReason,
  isSuspiciousEmptyModelResult,
  logModelRequestMediaSummary,
  logMediaBudgetProjection,
  logMediaCapabilityProjection,
  normalizeStreamError,
  normalizeModelToolCallsForRuntime,
  projectMessagesWithMediaAttachmentPaths,
  projectMessagesForInputFormat,
  projectMessagesForMediaBudget,
  readRawFinishReason,
} from "../helpers/index.js";
import type { RunModelTextRequestOptions, RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { modelRequestTokenLimitLogContext } from "./model-token-limits.js";
import { createModelStreamingEventQueue } from "./model-streaming-event-queue.js";
import {
  createTextBlock,
  getOrCreateReasoningBlock,
  getOrCreateTextBlock,
} from "./reasoning-stream.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "./model-runtime-headers.js";
import { isOutputTokenLimitFinishReason } from "./turn-output-token-continuation.js";
import {
  recordRequestContextComposition,
  recordRequestContextCompositionUsage,
} from "../context-composition/state.js";
import {
  finishProviderToolCard,
  persistProviderToolRoundContent,
  providerToolOutputText,
  settleUnfinishedProviderToolCards,
  startProviderToolCard,
  type ProviderToolRound,
} from "../provider-tool-rounds/contract.js";

const TOOL_INPUT_STREAM_DELTA_FALLBACK_FLUSH_CHARS = 4096;

function hasToolInputLineBreak(value: string): boolean {
  return (
    value.includes("\n") || value.includes("\r") || value.includes("\\n") || value.includes("\\r")
  );
}

export async function runModelTextRequest(
  this: AgentRuntimeInternal,
  options: RunModelTextRequestOptions,
): Promise<RuntimeModelTextResult> {
  const finishAssembly = beginLocalTurnPreparation(options.traceContext, "request_assembly");
  const model = options.model;
  const executionModelSelection = {
    providerId: model.providerId,
    modelId: model.modelId,
  };
  // An idle-time turn only overrode the default model of the parent runtime, and when a foreground child rebuilt the
  // request it still read the session config, so provider options/capability diverged from this round's model.
  // When a turn snapshot exists it must be adopted as a whole, and the fields of the user model must not be fallen back to with `??`.
  const mediaPathMessages = await projectMessagesWithMediaAttachmentPaths(
    options.messages,
    this.artifactStore,
  );
  const capabilityProjection = projectMessagesForInputFormat(
    mediaPathMessages,
    model.properties.inputFormat,
  );
  logMediaCapabilityProjection(this.logger, options.traceContext, capabilityProjection, {
    event: "model.request.media_capability_projection",
    message: "Model request media capability projection",
    model: `${model.providerId}/${model.modelId}`,
  });
  const mediaProjection = projectMessagesForMediaBudget(capabilityProjection.messages, {
    latestRealUserMessageIndex: options.latestRealUserMessageIndex,
  });
  logMediaBudgetProjection(this.logger, options.traceContext, mediaProjection, {
    event: "model.request.media_projection",
    message: "Model request media budget projection",
  });
  const projectedOptions =
    mediaProjection.messages === options.messages
      ? options
      : { ...options, messages: mediaProjection.messages };
  logModelRequestMediaSummary(this.logger, projectedOptions.traceContext, {
    incomingMessages: options.messages,
    mediaProjection,
    providerMessages: projectedOptions.messages,
  });
  // A normal request passes the model-level effective budget, and Compact passes the summary
  // task budget min(effective, 20K); the adapter only does provider compatibility mapping, and no longer applies an independent global cap.
  using statusSink = this.createModelStatusSink(
    projectedOptions.traceContext,
    projectedOptions.events,
    {
      ...(projectedOptions.onModelNetworkStatus
        ? { onStatus: projectedOptions.onModelNetworkStatus }
        : {}),
      ...(projectedOptions.streamRecovery
        ? { streamRecovery: projectedOptions.streamRecovery }
        : {}),
    },
  );
  const modelInvocationContext = {
    metadata: traceContextToLogContext(projectedOptions.traceContext),
    // The session type, retry budget and admission port are bound onto the handle by createRuntimeModel,
    // the same source as the model calls inside turn steps and tools.
    modelCall: {
      // An ordinary Agent Step used to rely only on metadata.querySource to infer
      // operation/actor in the Adapter; once the metadata is renamed or missing, it would be wrongly recorded as tool_internal_model_call.
      // The Runtime already owns the original execution semantics and should declare it directly at the request boundary, and the old mapping is only a compatibility fallback.
      actorKind: this.agentTelemetry.actorKind,
      operation: "agent_step" as const,
      operationId: projectedOptions.traceContext.spanId,
      ...(projectedOptions.streamRecovery
        ? {
            callCause: "recovery" as const,
            attributes: {
              streamRecoveryNumber: projectedOptions.streamRecovery.retryNumber,
            },
          }
        : {}),
    },
    statusSink,
    traceContext: projectedOptions.traceContext,
    refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(this, {
      abortSignal: projectedOptions.abortSignal,
      model,
      traceContext: projectedOptions.traceContext,
    }),
    // After SSE has already output, core recovery resends a new request; these requests all look like attempt=1 to the adapter,
    // so the recovery count must be passed over, to let the idle timeout increase step by step from the first-request window.
    streamIdleTimeoutRetryNumber: projectedOptions.streamRecovery?.retryNumber,
    streamRecovery: projectedOptions.streamRecovery,
  };
  const modelRequest = {
    messages: projectedOptions.messages,
    tools: projectedOptions.tools,
    toolSearchEnabled: projectedOptions.toolSearchEnabled,
    abortSignal: projectedOptions.abortSignal,
    ...(projectedOptions.maxOutputTokens !== undefined
      ? { options: { maxOutputTokens: projectedOptions.maxOutputTokens } }
      : {}),
  };

  this.logger?.debug(
    "Model request token limits",
    modelRequestTokenLimitLogContext({
      contextWindow: model.properties.contextWindow,
      maxOutputTokens: projectedOptions.maxOutputTokens,
      modelContextBudgetStrategy: this.config.modelContextBudgetStrategy,
      traceContext: projectedOptions.traceContext,
    }),
  );
  const contextUsageSnapshot = this.buildContextUsageSnapshot(projectedOptions);
  const contextUsageBreakdown = this.buildContextUsageBreakdownFromSnapshot(contextUsageSnapshot);
  this.logContextUsageSnapshot(projectedOptions, contextUsageSnapshot);
  // The "request" phase of the context composition and the ring come from the same decomposition (spec section 3.4).
  recordRequestContextComposition(this, {
    model,
    breakdown: contextUsageSnapshot.composition,
  });

  if (!this.shouldStreamModelText()) {
    const result = await runWithModelInvocationContext(modelInvocationContext, () =>
      model.generateText(modelRequest),
    );
    const normalizedToolCalls = normalizeModelToolCallsForRuntime(result.toolCalls, {
      logger: this.logger,
      model: executionModelSelection,
      source: "generateText",
      traceContext: projectedOptions.traceContext,
    });
    recordRequestContextCompositionUsage(this, contextUsageSnapshot.composition, result.usage);
    return {
      ...result,
      ...(contextUsageBreakdown.length > 0 ? { contextUsageBreakdown } : {}),
      toolCalls: normalizedToolCalls,
    };
  }

  // blockIndex is the arrival sequence number shared by all blocks (reasoning, text, tool) in one response, and is not reset when server tools split rounds.
  // Do not use the id in the provider event: the id of a tool_use event is the call id, not the block position.
  let nextBlockIndex = 0;
  const allocateBlockIndex = () => nextBlockIndex++;
  const lastAllocatedBlockIndex = () => (nextBlockIndex > 0 ? nextBlockIndex - 1 : undefined);
  const toolBlockIndexById = new Map<string, number>();
  // text/reasoning belong only to the current round; on each server built-in tool, collect them into providerToolRounds and start over.
  let text = "";
  let textBlocks: ModelTextContentBlock[] = [];
  const textById = new Map<string, ModelTextContentBlock>();
  // Only when this response already has a text block can a new block be attached to the previous line by the live UI; only then is text_start re-emitted.
  let hasTextBlockInResponse = false;
  let finishReason = "unknown";
  let usage: ModelUsage = {};
  let providerMetadata: Record<string, unknown> | undefined;
  let signedReasoningReset = false;
  let reasoning: ModelReasoningContentBlock[] = [];
  const reasoningById = new Map<string, ModelReasoningContentBlock>();
  const toolCalls: ModelToolCall[] = [];
  const toolCallIds = new Set<string>();
  const toolInputDeltaBuffers = new Map<ToolCallId, string>();
  const providerToolRounds: ProviderToolRound[] = [];
  const providerToolStartedAt = new Map<string, number>();
  let roundStartedAt = Date.now();
  const providerToolCardContext = {
    assistantMessageId: options.assistantMessageId,
    events: options.events,
    traceContext: options.traceContext,
  };
  const publishStreamSnapshot = () =>
    options.onStreamSnapshot?.({
      reasoning,
      text,
      textBlocks,
      ...(providerToolRounds.length > 0 ? { providerToolRounds } : {}),
    });
  const streamingEventQueue = createModelStreamingEventQueue({
    events: options.events,
    runtime: this,
    traceContext: options.traceContext,
  });
  const enqueueStreamingEvent = async (
    payload: Parameters<typeof streamingEventQueue.enqueue>[0],
  ) => {
    streamingEventQueue.enqueue(payload);
    await streamingEventQueue.maybeApplyBackpressure();
  };
  const enqueueStreamingEventAndDrain = async (
    payload: Parameters<typeof streamingEventQueue.enqueue>[0],
  ) => {
    streamingEventQueue.enqueue(payload);
    await streamingEventQueue.drain();
  };
  const flushToolInputDelta = async (toolCallId: ToolCallId) => {
    const delta = toolInputDeltaBuffers.get(toolCallId);
    if (!delta) {
      return;
    }
    toolInputDeltaBuffers.delete(toolCallId);
    this.logger?.debug("Model streaming tool input delta flushed", {
      ...traceContextToLogContext(options.traceContext),
      deltaLength: delta.length,
      event: "model.streaming.tool_input_delta.flush",
      module: "core.runtime",
      toolCallId,
    });
    await enqueueStreamingEvent({
      assistantMessageId: options.assistantMessageId,
      delta,
      done: false,
      kind: "tool_input_delta",
      toolCallId,
    });
  };
  const flushAllToolInputDeltas = async () => {
    for (const toolCallId of Array.from(toolInputDeltaBuffers.keys())) {
      await flushToolInputDelta(toolCallId);
    }
  };
  const appendToolInputDelta = async (toolCallId: ToolCallId, delta: string) => {
    if (!delta) {
      return;
    }
    const next = `${toolInputDeltaBuffers.get(toolCallId) ?? ""}${delta}`;
    toolInputDeltaBuffers.set(toolCallId, next);
    if (
      hasToolInputLineBreak(next) ||
      next.length >= TOOL_INPUT_STREAM_DELTA_FALLBACK_FLUSH_CHARS
    ) {
      // Experiment reason: the line-count experience of Write/Edit depends on content newlines reaching the UI as soon as possible.
      // Here a real/JSON-escaped newline triggers a flush, while keeping a fallback for overlong single lines,
      // so params without newlines are not buffered all the way to tool_input_end.
      await flushToolInputDelta(toolCallId);
    }
  };

  // Spark timing log: how long from asking the model to the first sign of an answer (shows where a slow send is spent).
  const sparkTimingStart = Date.now();
  let sparkTimingFirstEvent = false;
  let sparkTimingFirstThinking = false;
  let sparkTimingFirstText = false;
  const sparkTimingLog = (what: "first_event" | "first_thinking" | "first_text") => {
    this.logger?.info("Spark timing: model request to " + what, {
      ...traceContextToLogContext(options.traceContext),
      event: "ttft.spark." + what,
      elapsedMs: Date.now() - sparkTimingStart,
      modelId: model.modelId,
      module: "core.runtime",
      providerId: model.providerId,
    });
  };
  const modelStream = runWithModelInvocationContext(modelInvocationContext, () =>
    model.streamText(modelRequest),
  );
  finishAssembly();
  try {
    for await (const event of modelStream) {
      if (!sparkTimingFirstEvent) {
        sparkTimingFirstEvent = true;
        sparkTimingLog("first_event");
      }
      if (!sparkTimingFirstThinking && event.type === "reasoning_delta") {
        sparkTimingFirstThinking = true;
        sparkTimingLog("first_thinking");
      }
      if (!sparkTimingFirstText && event.type === "text_delta") {
        sparkTimingFirstText = true;
        sparkTimingLog("first_text");
      }
      switch (event.type) {
        case "start": {
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "start",
          });
          break;
        }

        case "text_start": {
          createTextBlock({ id: event.id, textBlocks, textById, allocateBlockIndex });
          hasTextBlockInResponse = true;
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "text_start",
          });
          break;
        }

        case "text_delta": {
          const { block, created } = getOrCreateTextBlock({
            id: event.id,
            textBlocks,
            textById,
            allocateBlockIndex,
            lastAllocatedBlockIndex,
          });
          block.text += event.text;
          if (created && hasTextBlockInResponse) {
            // This block has no text_start (for example an old id was reused after a tool), and the line of the previous text may still be open.
            // Re-emit it once, so live shows one line per text block just like cold resume.
            await enqueueStreamingEvent({
              assistantMessageId: options.assistantMessageId,
              delta: "",
              done: false,
              kind: "text_start",
            });
          }
          hasTextBlockInResponse = true;
          text += event.text;
          options.onStreamTextDelta?.(event.text);
          publishStreamSnapshot();
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: event.text,
            done: false,
            kind: "text_delta",
          });
          break;
        }

        case "text_end": {
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "text_end",
          });
          break;
        }

        case "reasoning_start": {
          const block = getOrCreateReasoningBlock({
            id: event.id,
            providerMetadata: event.providerMetadata,
            reasoning,
            reasoningById,
            allocateBlockIndex,
          });
          if (event.providerMetadata) {
            block.providerOptions = event.providerMetadata;
          }
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "reasoning_start",
          });
          break;
        }

        case "reasoning_delta": {
          const block = getOrCreateReasoningBlock({
            id: event.id,
            providerMetadata: event.providerMetadata,
            reasoning,
            reasoningById,
            allocateBlockIndex,
          });
          block.text += event.text;
          options.onStreamReasoningDelta?.(event.text);
          if (event.providerMetadata) block.providerOptions = event.providerMetadata;
          publishStreamSnapshot();
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: event.text,
            done: false,
            kind: "reasoning_delta",
          });
          break;
        }

        case "reasoning_end": {
          const block = reasoningById.get(event.id);
          if (block && event.providerMetadata) {
            block.providerOptions = event.providerMetadata;
          }
          reasoningById.delete(event.id);
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "reasoning_end",
          });
          break;
        }

        // The raw param stream keeps the wrapper structure; the target identity is produced by public admission, and then handed to the display projection through tool events.
        // Do not infer the execution target from param deltas, and do not adjust the model stream or tool scheduling timing for display identity.
        case "tool_input_start": {
          const toolCallId = event.id as ToolCallId;
          toolInputDeltaBuffers.delete(toolCallId);
          if (!toolBlockIndexById.has(event.id)) {
            toolBlockIndexById.set(event.id, allocateBlockIndex());
          }
          this.logger?.debug("Model streaming tool input started", {
            ...traceContextToLogContext(options.traceContext),
            event: "model.streaming.tool_input_start",
            module: "core.runtime",
            providerExecuted: event.providerExecuted,
            toolCallId,
            toolName: event.toolName,
          });
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "tool_input_start",
            providerExecuted: event.providerExecuted,
            toolCallId,
            toolName: event.toolName,
          });
          break;
        }

        case "tool_input_delta": {
          await appendToolInputDelta(event.id as ToolCallId, event.delta);
          break;
        }

        case "tool_input_end": {
          await flushToolInputDelta(event.id as ToolCallId);
          this.logger?.debug("Model streaming tool input ended", {
            ...traceContextToLogContext(options.traceContext),
            event: "model.streaming.tool_input_end",
            module: "core.runtime",
            toolCallId: event.id,
          });
          await enqueueStreamingEvent({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            kind: "tool_input_end",
            toolCallId: event.id as ToolCallId,
          });
          break;
        }

        case "tool_call": {
          const [toolCall] =
            normalizeModelToolCallsForRuntime([event.toolCall], {
              logger: this.logger,
              model: executionModelSelection,
              source: "streamText",
              traceContext: options.traceContext,
            }) ?? [];
          if (!toolCall) {
            break;
          }
          await flushToolInputDelta(toolCall.id as ToolCallId);
          if (toolCallIds.has(toolCall.id)) {
            // Defensive reason: protocol compatibility or custom adapter paths may redeliver the final tool_call of the same id;
            // the runtime dedupes by id, to avoid duplicate execution within the same response.
            break;
          }
          toolCallIds.add(toolCall.id);
          // Calls without tool_input_start (such as mcp_tool_use) are assigned here.
          // Must be earlier than push, onStreamToolCall and round splitting: they all pass this object on downstream.
          toolCall.blockIndex = toolBlockIndexById.get(toolCall.id) ?? allocateBlockIndex();
          toolCalls.push(toolCall);
          this.logger?.debug("Model streaming tool call completed", {
            ...traceContextToLogContext(options.traceContext),
            event: "model.streaming.tool_call",
            inputKeys:
              typeof toolCall.input === "object" &&
              toolCall.input !== null &&
              !Array.isArray(toolCall.input)
                ? Object.keys(toolCall.input as Record<string, unknown>)
                : [],
            module: "core.runtime",
            toolCallId: toolCall.id,
            toolName: toolCall.name,
          });
          await enqueueStreamingEventAndDrain({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: false,
            input: toolCall.input,
            kind: "tool_call",
            toolCallId: toolCall.id as ToolCallId,
            toolName: toolCall.name,
          });
          options.onStreamToolCall?.(toolCall);
          if (toolCall.providerExecuted) {
            // Server-executed: close out the current round and persist in stream order; the card first shows as running, and the result event fills it in later.
            // messageId is the message this round's parts are persisted to, and is also the compact grouping key (the same as message.info.id on cold resume).
            const round: ProviderToolRound = {
              messageId: options.assistantMessageId,
              reasoning,
              text,
              textBlocks,
              toolCall,
            };
            providerToolRounds.push(round);
            await persistProviderToolRoundContent(
              this,
              providerToolCardContext,
              round,
              roundStartedAt,
            );
            text = "";
            textBlocks = [];
            textById.clear();
            reasoning = [];
            reasoningById.clear();
            roundStartedAt = Date.now();
            providerToolStartedAt.set(toolCall.id, roundStartedAt);
            await startProviderToolCard(this, providerToolCardContext, toolCall, roundStartedAt);
            publishStreamSnapshot();
          }
          break;
        }

        case "provider_tool_result": {
          const round = providerToolRounds.find(
            (candidate) => candidate.toolCall.id === event.toolCallId && !candidate.result,
          );
          if (!round) break;
          const result = { output: providerToolOutputText(event.output), isError: event.isError };
          round.result = result;
          await streamingEventQueue.drain();
          await finishProviderToolCard(
            this,
            providerToolCardContext,
            { ...round, result },
            providerToolStartedAt.get(round.toolCall.id) ?? roundStartedAt,
          );
          publishStreamSnapshot();
          break;
        }

        case "finish": {
          finishReason = event.finishReason;
          usage = event.usage;
          providerMetadata = event.providerMetadata;
          signedReasoningReset = event.signedReasoningReset === true;
          await flushAllToolInputDeltas();
          await enqueueStreamingEventAndDrain({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: true,
            kind: "finish",
          });
          break;
        }

        case "error": {
          await flushAllToolInputDeltas();
          await enqueueStreamingEventAndDrain({
            assistantMessageId: options.assistantMessageId,
            delta: "",
            done: true,
            kind: "error",
          });
          // The error chunk of the AI SDK is often a plain object of ProviderBusinessError (such as 3007),
          // and a bare JSON.stringify would lose providerCode, leaving the UI only the generic stream failure text.
          throw normalizeStreamError(event.error);
        }
      }
    }
  } catch (error) {
    await streamingEventQueue.drain();
    // When a failure or cancel happens between the server call and the result, the card also needs a final state; a close-out failure must not cover the original error.
    await settleUnfinishedProviderToolCards(
      this,
      providerToolCardContext,
      providerToolRounds,
      providerToolStartedAt,
    ).then(
      (settled) => settled && publishStreamSnapshot(),
      (settleError) =>
        this.logger?.warn("Failed to settle provider tool cards after stream failure", {
          ...traceContextToLogContext(options.traceContext),
          event: "model.runtime.stream.provider_tool_settle_failed",
          module: "core.runtime",
          error: settleError instanceof Error ? settleError.message : String(settleError),
        }),
    );
    throw error;
  }
  await streamingEventQueue.drain();
  if (
    await settleUnfinishedProviderToolCards(
      this,
      providerToolCardContext,
      providerToolRounds,
      providerToolStartedAt,
    )
  ) {
    publishStreamSnapshot();
  }

  const rawFinishReason = readRawFinishReason(providerMetadata);
  const outputTokenLimit = isOutputTokenLimitFinishReason(finishReason, rawFinishReason);
  // The same rule as the turn layer: a server built-in tool already cut into an earlier round does not count as a call of this step, and overflowing the window still goes to Reactive Compact.
  const contextExceeded =
    toolCalls.every((toolCall) =>
      providerToolRounds.some((round) => round.toolCall.id === toolCall.id),
    ) &&
    !outputTokenLimit &&
    isContextExceededFinishReason(finishReason, rawFinishReason);
  if (contextExceeded) {
    // If HTTP 200 + finish metadata were thrown early as a stream exception here, it would first be taken over by generic broken-stream recovery,
    // bypassing the turn layer's Reactive Compact. Keep the raw result, and let the turn layer handle the window overflow semantics uniformly.
    this.logger?.warn("Model stream ended with provider context overflow", {
      ...traceContextToLogContext(options.traceContext),
      event: "model.runtime.stream.context_exceeded",
      finishReason,
      module: "core.runtime",
      modelProviderId: executionModelSelection.providerId,
      modelId: executionModelSelection.modelId,
      rawFinishReason,
      textLength: text.length,
      toolCallCount: toolCalls.length,
    });
  }

  if (
    isContentFilteredEmptyModelResult(finishReason, rawFinishReason, text.length, toolCalls.length)
  ) {
    this.logger?.warn("Model stream was blocked by provider content filter", {
      ...traceContextToLogContext(options.traceContext),
      event: "model.runtime.stream.content_filtered",
      finishReason,
      module: "core.runtime",
      modelProviderId: executionModelSelection.providerId,
      modelId: executionModelSelection.modelId,
      rawFinishReason,
    });
    throw createContentFilteredModelResultError({
      finishReason,
      model: executionModelSelection,
      rawFinishReason,
    });
  }

  // When a stream ends with finishReason=unknown after emitting only start/prelude, it is recorded as the suspicious empty of turn-model-step.
  // Here providerMetadata/empty completion is scanned once more before returning the result.
  if (
    !contextExceeded &&
    !outputTokenLimit &&
    isSuspiciousEmptyModelResult(finishReason, text.length, toolCalls.length, usage)
  ) {
    // zcode-plan often returns an HTTP 200 empty SSE, and the finish/providerMetadata summary must be printed before throwing, so one does not see only the generic UI text.
    this.logger?.warn("Model stream ended with suspicious empty completion", {
      ...traceContextToLogContext(options.traceContext),
      event: "model.runtime.stream.suspicious_empty",
      module: "core.runtime",
      modelProviderId: executionModelSelection.providerId,
      modelId: executionModelSelection.modelId,
      textLength: text.length,
      toolCallCount: toolCalls.length,
      ...buildSuspiciousEmptyDiagnostics({
        finishReason,
        providerMetadata,
        rawFinishReason,
      }),
    });
    finalizeSuspiciousEmptyModelResult({
      finishReason,
      model: executionModelSelection,
      providerMetadata,
      rawFinishReason,
    });
  }

  recordRequestContextCompositionUsage(this, contextUsageSnapshot.composition, usage);
  return {
    ...(contextUsageBreakdown.length > 0 ? { contextUsageBreakdown } : {}),
    finishReason,
    providerMetadata,
    reasoning: reasoning.length > 0 ? reasoning : undefined,
    text,
    textBlocks,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    ...(providerToolRounds.length > 0 ? { providerToolRounds } : {}),
    usage,
    ...(signedReasoningReset ? { signedReasoningReset } : {}),
  };
}
