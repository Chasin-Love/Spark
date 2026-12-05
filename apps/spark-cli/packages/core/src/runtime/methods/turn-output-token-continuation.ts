import type { RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { toTokenUsageInfo } from "../helpers/index.js";
import {
  OUTPUT_TOKEN_CONTINUATION_SOURCE,
  buildAssistantEntries,
  countContextPrefixMessages,
  createRuntimeAssistantEntry,
  hasAssistantReasoningContent,
  withSignedReasoningReset,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import {
  createProviderToolRoundEntries,
  hasProviderToolRoundContent,
  orderedAssistantHistoryBlocks,
  providerToolRoundsCompactGroupKey,
  withCompactGroupKey,
} from "../provider-tool-rounds/contract.js";
import { buildProjectionAnchor } from "./projection-anchor.js";
import { persistRuntimeReminderMessage } from "./runtime-reminder-persistence.js";
import type { RegularTurnLoopState, TurnRequestState } from "./turn-loop-state.js";

export const OUTPUT_TOKEN_CONTINUE_PROMPT =
  "Output token limit hit. Resume directly — no apology, no recap of what you were doing. Pick up mid-thought if that is where the cut happened. Break remaining work into smaller pieces.";

export const OUTPUT_TOKEN_LIMIT_ERROR_MESSAGE =
  "The model's response exceeded the output token maximum.";

const MAX_OUTPUT_TOKEN_CONTINUATIONS = 3;
const OUTPUT_LIMIT_RAW_REASONS = new Set([
  "max_tokens",
  "max_output_tokens",
  "model_context_window_exceeded",
]);

type OutputTokenContinuationDecision = "continue" | "exhausted" | "none";

export function classifyOutputTokenContinuation(input: {
  finishReason: string | undefined;
  rawFinishReason: string | undefined;
  toolCallCount: number;
  continuationCount: number;
}): OutputTokenContinuationDecision {
  if (input.toolCallCount > 0) return "none";
  if (!isOutputTokenLimitFinishReason(input.finishReason, input.rawFinishReason)) {
    return "none";
  }
  return input.continuationCount < MAX_OUTPUT_TOKEN_CONTINUATIONS ? "continue" : "exhausted";
}

export function isOutputTokenLimitFinishReason(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
): boolean {
  // Intentional design (not a bug): model_context_window_exceeded in a successful response belongs to Continue.

  // Even if content is entirely empty, it shares at most 3 recoveries;
  // Anthropic allows input not exceeding the window while input + max_tokens does; generation filling the window truncates a successful response,
  // which is not equal to a request failure caused by input itself exceeding the window, and must not be turned into an exception by name alone and preempt Reactive Compact.
  // Behavior difference: before, seeing this successful stop reason tried Reactive Compact; now it first saves the partial,
  // appends Continue, then goes back to the outer loop to check Micro/Auto Compact, and after compressing when needed starts the continuation.
  // If the continuation throws a real window-overflow exception, retry the current continuation after Reactive Compact succeeds, and report an error if it cannot recover;
  // compaction neither appends an extra Continue nor resets the used count, and the three-time limit does not include compaction requests and exception retries.
  // When the fourth is still a successful truncation, report an error by the output limit, and do not additionally try one more Reactive Compact.
  // Therefore, if the server keeps returning this marker while local auto compaction is not triggered, it may run out after several ineffective continuations;
  // this trade-off keeps the original convention of continuing first and compacting on demand, and does not guarantee the next continuation will succeed.
  return finishReason === "length" || OUTPUT_LIMIT_RAW_REASONS.has(rawFinishReason ?? "");
}

function createOutputTokenContinuationEntry(): RuntimeMessageEntry {
  return {
    message: { role: "user", content: OUTPUT_TOKEN_CONTINUE_PROMPT },
    metadata: { source: OUTPUT_TOKEN_CONTINUATION_SOURCE },
  };
}

export function preserveCanonicalContextPrefix(
  currentCanonicalEntries: readonly RuntimeMessageEntry[],
  turnLocalEntries: readonly RuntimeMessageEntry[],
): readonly RuntimeMessageEntry[] {
  // A config refresh immediately replaces the canonical prefix, while the recovery chain keeps holding the old
  // prefix of the atomic Turn. If a turn-local Compact wrote back as a whole it would undo the refresh, so only the converted conversation tail is committed.
  return [
    ...currentCanonicalEntries.slice(0, countContextPrefixMessages(currentCanonicalEntries)),
    ...turnLocalEntries.slice(countContextPrefixMessages(turnLocalEntries)),
  ];
}

export function appendTurnRequestEntries(
  state: TurnRequestState,
  entries: readonly RuntimeMessageEntry[],
): void {
  if (entries.length === 0) return;
  state.entries = [...state.entries, ...entries];
}

export function commitTurnRequestEntries(
  runtime: AgentRuntimeInternal,
  state: TurnRequestState,
  entries: readonly RuntimeMessageEntry[],
): void {
  if (entries.length === 0) return;
  // Record the time first, then add it to the history and this round's request entries separately, so both sides have the same time (the silent reminder counts from it).
  const time = runtime.now().getTime();
  const timed = entries.map((entry) => (entry.time === undefined ? { ...entry, time } : entry));
  // A candidate definition must not land in history during request preparation/estimation; normal, streaming recovery and keeping the partial share this commit point.
  const delivery = state.toolSearchDelivery;
  let recorded = committedToolSearchDelivery(state) !== undefined;
  const committed = delivery
    ? timed.map((entry) => {
        if (recorded || entry.kind === "attachment" || entry.message.role !== "assistant")
          return entry;
        // An empty response can be kept as a usage anchor, but it cannot be used to solidify an already delivered definition.
        const message = entry.message;
        if (!message.content.length && !message.toolCalls?.length) return entry;
        recorded = true;
        return { ...entry, toolSearchDelivery: delivery };
      })
    : timed;
  runtime.messageHistory.addEntries(committed);
  appendTurnRequestEntries(state, committed);
}

export function committedToolSearchDelivery(state: TurnRequestState) {
  const delivery = state.toolSearchDelivery;
  return delivery &&
    state.entries.some(
      (entry) => entry.kind !== "attachment" && entry.toolSearchDelivery === delivery,
    )
    ? delivery
    : undefined;
}

export function commitAssistantToTurnRequest(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  result: RuntimeModelTextResult,
  toolCalls: Parameters<typeof createRuntimeAssistantEntry>[1],
): boolean {
  // The provider result metadata may report another model; assistant attribution must use
  // the Model already bound to the Turn, to avoid the recovery chain reintroducing the old provider-owned model identity.
  const modelRef = { providerId: state.model.providerId, modelId: state.model.modelId };
  const orderedBlocks = orderedAssistantHistoryBlocks(result, toolCalls);
  if (orderedBlocks) {
    // Ordered results and cold resume share buildAssistantEntries, and the entries of live and cold resume are the same.
    const entries = buildAssistantEntries({
      blocks: orderedBlocks,
      model: modelRef,
      tokens: toTokenUsageInfo(result.usage),
      groupKey: providerToolRoundsCompactGroupKey(result.providerToolRounds),
    });
    // A request that succeeds after signature repair likewise records the marker on the first assistant; the ordered branch of cold resume handles the result of
    // buildAssistantEntries the same way by message metadata, and the entries on both sides are consistent.
    commitTurnRequestEntries(runtime, state.turnRequestState, markRepairedStep(entries, result));
    return entries.length > 0;
  }
  const reasoning = result.reasoning?.filter(hasAssistantReasoningContent);
  const hasFinalRoundContent =
    state.modelResponse.length > 0 || (reasoning?.length ?? 0) > 0 || (toolCalls?.length ?? 0) > 0;
  const hasProviderRounds = hasProviderToolRoundContent(result.providerToolRounds);
  if (!hasFinalRoundContent && !hasProviderRounds) return false;
  // Earlier rounds cut out by server built-in tools go before the last round, and each round carries its own calls and results.
  const providerRoundEntries = createProviderToolRoundEntries(
    result.providerToolRounds,
    modelRef,
    hasAssistantReasoningContent,
  );
  // Earlier rounds and the last round belong to the same persisted assistant, and compact must count them as one group.
  const compactGroupKey = providerToolRoundsCompactGroupKey(result.providerToolRounds);
  // When there are server built-in tool rounds, the provider usage is the sum of multi-round requests inside the server (about the round count times a single context),
  // and cannot serve as a context estimate anchor; no tokens attached, and the estimate falls back to the previous real anchor plus the local increment. Cold resume likewise attaches none.
  const contextUsage = compactGroupKey ? undefined : toTokenUsageInfo(result.usage);
  const stepEntries = hasFinalRoundContent
    ? [
        ...providerRoundEntries,
        createRuntimeAssistantEntry(
          state.modelResponse,
          toolCalls,
          reasoning,
          modelRef,
          contextUsage,
        ),
      ]
    : providerRoundEntries;
  commitTurnRequestEntries(
    runtime,
    state.turnRequestState,
    withCompactGroupKey(markRepairedStep(stepEntries, result), compactGroupKey),
  );
  return true;
}

/** A request that succeeds after signature repair: record the marker on the first assistant produced in this step (see withSignedReasoningReset). */
export function markRepairedStep(
  entries: readonly RuntimeMessageEntry[],
  result: Pick<RuntimeModelTextResult, "signedReasoningReset">,
): RuntimeMessageEntry[] {
  return result.signedReasoningReset ? withSignedReasoningReset(entries) : [...entries];
}

export { hasAssistantReasoningContent };

/**
 * Append a Continue after the truncated assistant: first write it to the store as a hidden reminder record, then enter the canonical history and this round's request.
 * Reason for the fix: Continue used to exist only in this round's request; the first request of the next round does not have it, and the truncated assistant segments would also merge into one,
 * so the prefix changes from the truncation point and the cache is invalidated, and cold resume is the same. When the store write fails, throw upward, and do not fall back to an in-memory-only Continue.
 */
export async function appendOutputTokenContinuation(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  // Like other hidden reminders it does not move the conversation pointer.
  const entry = await persistRuntimeReminderMessage.call(
    runtime,
    createOutputTokenContinuationEntry(),
    state.turnTraceContext,
    { anchor: buildProjectionAnchor(state.turnTraceContext, "synthetic") },
  );
  commitTurnRequestEntries(runtime, state.turnRequestState, [entry]);
  state.turnRequestState.outputTokenContinuationCount += 1;
}

export function completeOutputTokenRecovery(state: TurnRequestState): void {
  state.outputTokenContinuationCount = 0;
}

export function finishOutputTokenRecovery(state: TurnRequestState): void {
  completeOutputTokenRecovery(state);
}
