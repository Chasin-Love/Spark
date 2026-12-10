// Live cards and persistence for a Provider's built-in tools: the client does not execute these tools, but shows the call and
// the returned result like an ordinary tool's, and persists them in stream order (cold recovery replays turns split by part order).
// The event sequence matches browser-turn-screenshot's synthetic tool: Scheduled -> Started -> Result.
import {
  SessionEventType,
  createPartId,
  type MessageId,
  type ModelToolCall,
  type SessionEvent,
  type ToolCallId,
  type TraceContext,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { PROVIDER_EXECUTED_TOOL_PART_METADATA_KEY, type ProviderToolRound } from "./rounds.js";
import { hasAssistantReasoningContent } from "../methods/turn-output-token-continuation.js";
import { persistTextBlockParts } from "../methods/message-persistence.js";

/** The card goes through the MCP renderer: the server itself executes these built-in tools as MCP.*/
const PROVIDER_TOOL_DISPLAY_SERVER_NAME = "server";

/** The result written when the stream ends, fails or is cancelled before a result arrives; same semantics as a local tool's interrupted result.*/
export const PROVIDER_TOOL_INTERRUPTED_RESULT =
  "[Server-side tool execution was interrupted before its result arrived]";

interface ProviderToolCardContext {
  assistantMessageId: MessageId;
  events: SessionEvent[];
  traceContext: TraceContext;
}

/**
 * Settles result-less rounds as interrupted: the card gets a Result terminal state and the tool part persists (cold recovery splits rounds by it),
 * so both live replay and cold recovery get tool_use + an error result. Returns whether any round was settled.
 */
export async function settleUnfinishedProviderToolCards(
  runtime: AgentRuntimeInternal,
  context: ProviderToolCardContext,
  rounds: readonly ProviderToolRound[],
  startedAtByCallId: ReadonlyMap<string, number>,
): Promise<boolean> {
  let settled = false;
  for (const round of rounds) {
    if (round.result) continue;
    const result = { output: PROVIDER_TOOL_INTERRUPTED_RESULT, isError: true };
    round.result = result;
    settled = true;
    await finishProviderToolCard(
      runtime,
      context,
      { ...round, result },
      startedAtByCallId.get(round.toolCall.id) ?? Date.now(),
    );
  }
  return settled;
}

export async function persistProviderToolRoundContent(
  runtime: AgentRuntimeInternal,
  context: ProviderToolCardContext,
  round: ProviderToolRound,
  startedAt: number,
): Promise<void> {
  const endedAt = Date.now();
  for (const reasoning of round.reasoning) {
    if (!hasAssistantReasoningContent(reasoning)) continue;
    await runtime.persistPart(
      {
        id: createPartId(),
        sessionID: runtime.sessionId,
        messageID: context.assistantMessageId,
        type: "reasoning",
        text: reasoning.text,
        ...(reasoning.blockIndex !== undefined ? { blockIndex: reasoning.blockIndex } : {}),
        metadata: reasoning.providerOptions,
        time: { start: startedAt, end: endedAt },
      },
      context.traceContext,
    );
  }
  await persistTextBlockParts(
    runtime,
    {
      messageId: context.assistantMessageId,
      textBlocks: round.textBlocks,
      text: round.text,
      time: { start: startedAt, end: endedAt },
    },
    context.traceContext,
  );
}

export async function startProviderToolCard(
  runtime: AgentRuntimeInternal,
  context: ProviderToolCardContext,
  toolCall: ModelToolCall,
  startedAt: number,
): Promise<void> {
  const toolCallId = toolCall.id as ToolCallId;
  const display = providerToolDisplay(toolCall.name);
  await appendEvent(runtime, context, SessionEventType.ToolCallScheduled, {
    toolCallId,
    assistantMessageId: context.assistantMessageId,
    toolName: toolCall.name,
    input: toolCall.input,
    dependencies: [],
    canRunParallel: false,
    display,
    schedule: { parallelGroups: [[toolCallId]], executionOrder: [toolCallId] },
  });
  await appendEvent(runtime, context, SessionEventType.ToolCallStarted, {
    toolCallId,
    toolName: toolCall.name,
    startedAt: new Date(startedAt),
    display,
  });
}

export async function finishProviderToolCard(
  runtime: AgentRuntimeInternal,
  context: ProviderToolCardContext,
  round: ProviderToolRound & { result: NonNullable<ProviderToolRound["result"]> },
  startedAt: number,
): Promise<void> {
  const { toolCall, result } = round;
  const toolCallId = toolCall.id as ToolCallId;
  const endedAt = Date.now();
  const display = providerToolDisplay(toolCall.name);
  const input = toRecord(toolCall.input);
  await runtime.persistPart(
    {
      id: createPartId(),
      sessionID: runtime.sessionId,
      messageID: context.assistantMessageId,
      type: "tool",
      callID: toolCall.id,
      ...(toolCall.blockIndex !== undefined ? { blockIndex: toolCall.blockIndex } : {}),
      tool: toolCall.name,
      metadata: { [PROVIDER_EXECUTED_TOOL_PART_METADATA_KEY]: true },
      state: result.isError
        ? {
            status: "error",
            input,
            error: result.output,
            metadata: { schemaVersion: 1, display },
            time: { start: startedAt, end: endedAt },
          }
        : {
            status: "completed",
            input,
            output: result.output,
            title: toolCall.name,
            metadata: { schemaVersion: 1, display },
            time: { start: startedAt, end: endedAt },
          },
    },
    context.traceContext,
  );
  await appendEvent(runtime, context, SessionEventType.ToolCallResult, {
    toolCallId,
    result: result.isError
      ? {
          success: false,
          content: result.output,
          display,
          error: { type: "provider_tool_error", message: result.output },
        }
      : { success: true, content: result.output, display },
    duration: endedAt - startedAt,
  });
}

function providerToolDisplay(toolName: string) {
  return { kind: "mcp_tool" as const, serverName: PROVIDER_TOOL_DISPLAY_SERVER_NAME, toolName };
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function appendEvent(
  runtime: AgentRuntimeInternal,
  context: ProviderToolCardContext,
  type: SessionEventType,
  payload: unknown,
): Promise<void> {
  const event = runtime.createEvent(type, payload, context.traceContext);
  await runtime.appendEvent(event, context.traceContext);
  context.events.push(event);
}
