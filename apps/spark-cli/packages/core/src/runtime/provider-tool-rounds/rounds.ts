// Provider built-in tool rounds (GLM's analyze_image / webReader etc.).
//
// After executing a built-in tool server-side, the server merges the rounds into one response. Here the response is split into 'rounds' by server-side tool:
// each round is the reasoning/text before that tool plus this call and its result; the last round (client tool or final answer) stays as before.
// On replay each round is written as assistant(text, toolCalls=[server-side tool]) + tool(result), matching the server-internally spliced rounds;
// the rounds' bodies must not be spliced into one assistant message (the model would mimic the server-rendered text and fake a tool call).
import type {
  Model,
  ModelReasoningContentBlock,
  ModelTextContentBlock,
  ModelToolCall,
} from "@spark/contracts";
import {
  createRuntimeAssistantEntry,
  createRuntimeToolResultEntry,
  hasOrderedAssistantHistoryBlocks,
  type AssistantHistoryBlock,
  type RuntimeMessageEntry,
  type ToolCallInput,
} from "../../agent/message-history.js";

export interface ProviderToolRound {
  /**
   * The id of the persisted assistant message this round lands in. The compact group key uses it: a tool-call id only pairs
   * within a single response and is not session-unique (some implementations renumber from call_1 every response), so it cannot stand in for response identity.
   */
  messageId: string;
  reasoning: ModelReasoningContentBlock[];
  text: string;
  /** This round's text blocks in arrival order; `text` is their direct concatenation.*/
  textBlocks?: ModelTextContentBlock[];
  toolCall: ModelToolCall;
  /** Normally filled by provider_tool_result or interrupted settlement; when still missing (settlement failed), only the body is replayed, leaving no result-less call behind.*/
  result?: { output: string; isError: boolean };
}

/** The SDK-delivered result is a `[{type:"text", text}]` array; unified into text both model and UI can read.*/
export function providerToolOutputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output
      .map((item) =>
        item &&
        typeof item === "object" &&
        (item as { type?: unknown }).type === "text" &&
        typeof (item as { text?: unknown }).text === "string"
          ? (item as { text: string }).text
          : JSON.stringify(item),
      )
      .join("");
  }
  if (output instanceof Error) return output.message;
  return output === undefined ? "" : JSON.stringify(output);
}

export function createProviderToolRoundEntries(
  rounds: readonly ProviderToolRound[] | undefined,
  model?: Pick<Model, "providerId" | "modelId">,
  hasReasoningContent: (block: ModelReasoningContentBlock) => boolean = () => true,
): RuntimeMessageEntry[] {
  const entries: RuntimeMessageEntry[] = [];
  for (const round of rounds ?? []) {
    const reasoning = round.reasoning.filter(hasReasoningContent);
    const toolCalls = round.result
      ? [{ id: round.toolCall.id, name: round.toolCall.name, input: round.toolCall.input }]
      : undefined;
    if (round.text.length === 0 && reasoning.length === 0 && !toolCalls) continue;
    entries.push(
      createRuntimeAssistantEntry(
        round.text,
        toolCalls,
        reasoning.length > 0 ? reasoning : undefined,
        model,
      ),
    );
    if (round.result) {
      entries.push(
        createRuntimeToolResultEntry(
          round.toolCall.id,
          round.toolCall.name,
          round.result.output,
          round.result.isError,
        ),
      );
    }
  }
  return entries;
}

/**
 * Converts one model output (with server-side tool rounds) into ordered blocks. Returns undefined when any block lacks blockIndex,
 * and the caller falls back to the old logic (see docs/design/v2/model/assistant-block-order.md).
 */
export function orderedAssistantHistoryBlocks(
  output: {
    reasoning?: readonly ModelReasoningContentBlock[];
    textBlocks?: readonly ModelTextContentBlock[];
    providerToolRounds?: readonly ProviderToolRound[];
  },
  localToolCalls?: readonly ToolCallInput[],
): AssistantHistoryBlock[] | undefined {
  if (!output.textBlocks) return undefined;
  const blocks: AssistantHistoryBlock[] = [];
  for (const round of output.providerToolRounds ?? []) {
    if (!round.textBlocks) return undefined;
    blocks.push(...contentHistoryBlocks(round.reasoning, round.textBlocks), {
      kind: "provider_tool",
      call: round.toolCall,
      ...(round.result ? { result: round.result } : {}),
    });
  }
  blocks.push(
    ...contentHistoryBlocks(output.reasoning ?? [], output.textBlocks),
    ...(localToolCalls ?? []).map((call): AssistantHistoryBlock => ({ kind: "tool", call })),
  );
  return hasOrderedAssistantHistoryBlocks(blocks) ? blocks : undefined;
}

function contentHistoryBlocks(
  reasoning: readonly ModelReasoningContentBlock[],
  textBlocks: readonly ModelTextContentBlock[],
): AssistantHistoryBlock[] {
  return [...reasoning, ...textBlocks].map((block) => ({ kind: "content", block }));
}

export function hasProviderToolRoundContent(
  rounds: readonly ProviderToolRound[] | undefined,
): boolean {
  return (rounds ?? []).some(
    (round) => round.text.length > 0 || round.reasoning.length > 0 || round.result !== undefined,
  );
}

/**
 * The rounds split from one response and the last round are one assistant message in the database but several assistant entries in the runtime.
 * compact picks retention ranges by 'groups starting with assistant', while the persistence boundary follows database messages; stamping these entries with one group key
 * keeps both sides' group counts equal (otherwise cold recovery would bring back server-side tool results that already entered the summary). The key is the persisted message id, the same value cold recovery uses;
 * two adjacent responses therefore always have different keys. Returns undefined when there are no rounds, leaving the original behavior unchanged.
 */
export function providerToolRoundsCompactGroupKey(
  rounds: readonly ProviderToolRound[] | undefined,
): string | undefined {
  return rounds?.[0]?.messageId;
}

/** The marker on a persisted ToolPart: the provider executed it server-side, the client does not execute it, and cold recovery replays it by round.*/
export const PROVIDER_EXECUTED_TOOL_PART_METADATA_KEY = "providerExecuted";

export function isProviderExecutedToolPartMetadata(
  metadata: Record<string, unknown> | undefined,
): boolean {
  return metadata?.[PROVIDER_EXECUTED_TOOL_PART_METADATA_KEY] === true;
}
