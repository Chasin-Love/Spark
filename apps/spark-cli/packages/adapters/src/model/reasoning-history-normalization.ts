import type {
  ModelInputMessage,
  ModelMessageContentBlock,
  ModelReasoningContentBlock,
  ModelId,
  ModelProviderId,
} from "@spark/contracts";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import { inspectProviderFailure } from "./failure-classifier.js";
import { getHttpResponseStatus, getStatusCode, unwrapRetryError } from "./failure-inspection.js";
import type { AiSdkProviderKind } from "./model-execution.js";
import {
  hasOpenAiEncryptedReasoning,
  orderedAssistantItems,
  type OrderedAssistantItem,
} from "./transform.js";

const EMPTY_ASSISTANT_CONTENT_FALLBACK = "(no content)";
const REJECTED_REASONING_FALLBACK = "[Thinking removed]";
// The structured error code OpenAI Responses returns when it rejects carried-back encrypted reasoning.
const OPENAI_INVALID_ENCRYPTED_CONTENT_CODE = "invalid_encrypted_content";
// The confirmed original text from compatible gateways without a code: it names the ciphertext first, then says validation failed or expired.
const ENCRYPTED_CONTENT_NAMES = ["encrypted content", "encrypted_content"] as const;
const ENCRYPTED_CONTENT_REJECTION_PHRASES = ["could not be verified", "has expired"] as const;
// Max characters of provider error text kept in signature-rejection retry logs: enough to locate the cause, without writing the whole response body into the log.
const REJECTION_PROVIDER_MESSAGE_MAX_CHARS = 2000;
// The response header a provider returns when thinking prefixes disagree, stating the failing block's position; used only for log diagnostics.
const THINKING_PREFIX_MISMATCH_HEADER = "anthropic-thinking-prefix-mismatch";

// Old history keeps the builtin identity, while the current plan moved to account identity; Individual/Team
// also use different IDs. These explicit identities of the same service are recognized only during reasoning replay, without changing plan selection or auth.
// The plan display grouping cannot be reused: Start/Off-Peak/API access is outside this signature compatibility range.
const REASONING_PROVIDER_GROUPS: readonly (readonly string[])[] = [
  [
    "builtin:zai-coding-plan",
    BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan,
    BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan,
  ],
  [
    "builtin:bigmodel-coding-plan",
    BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
  ],
];

// Here blocks in messages are only filtered, moved, or completed; messages are never deleted or merged. A reply with no visible content (only thinking and blank text) is deleted by core
// at the projection's first step (requestCapabilities.dropReasoningOnlyOrBlankAssistants).
// Fix reason: this used to delete such replies too, later than core's MCS landing point; the system before the deleted reply then sat directly before user,
// and the provider returned 400 (role 'system' must precede an 'assistant' message).
export function normalizeReasoningHistory(
  messages: ModelInputMessage[],
  targetModel?: { modelId: ModelId; providerId: ModelProviderId },
): ModelInputMessage[] {
  const compatibleHistory = removeCrossModelReasoning(
    messages,
    targetModel,
    isSignedOrRedactedReasoning,
  );
  // Ordered-entry rules are computed after cross-model filtering; see docs/design/v2/model/assistant-block-order.md.
  const orderedHistory = mapMessages(compatibleHistory, applyOrderedAssistantRules);
  const withoutTrailingReasoning = removeTrailingReasoning(orderedHistory);
  return removeReasoningBeforeRepairMarker(
    repairEmptyAssistantContent(withoutTrailingReasoning),
    removeRejectedReasoning,
  );
}

/**
 * A request that succeeds after a signature fix records signedReasoningReset on the produced assistant.
 * Fix reason: the fix used to change only that one request's copy, so the rejected signature block in history went out again on the next request,
 * the server rejected it likewise, and every later request took a 400 before being fixed again; after the block is put back, the
 * thinking generated during its absence also goes stale. Here messages before the last mark are processed by the same rule as the fixing pass,
 * placed after the structure passes (same order as the fix retry), so the prefix is byte-identical to what the fixing pass sent.
 */
function removeReasoningBeforeRepairMarker(
  messages: ModelInputMessage[],
  removeRejected: (messages: ModelInputMessage[]) => ModelInputMessage[],
): ModelInputMessage[] {
  const markerIndex = messages.findLastIndex(
    (message) => message.role === "assistant" && message.signedReasoningReset === true,
  );
  if (markerIndex <= 0) return messages;
  const before = messages.slice(0, markerIndex);
  const repaired = removeRejected(before);
  return repaired === before ? messages : [...repaired, ...messages.slice(markerIndex)];
}

export function removeRejectedReasoning(messages: ModelInputMessage[]): ModelInputMessage[] {
  const filtered = filterReasoningBlocks(messages, isSignedOrRedactedReasoning);
  if (filtered === messages) return messages;

  const result = filtered.slice();
  for (let index = 0; index < filtered.length; index += 1) {
    if (filtered[index] === messages[index]) continue;

    const message = filtered[index]!;
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;

    let content = message.content.filter(
      (block) => block.type !== "text" || block.text.trim().length > 0,
    );
    if (!hasToolCalls(message) && content.every((block) => block.type === "reasoning")) {
      // Judged by the pre-rewrite message: empty content after all thinking blocks are deleted still counts as ordered.
      const original = messages[index]!;
      const ordered = orderedMessageItems(original) !== undefined;
      content = [
        ...content,
        {
          type: "text",
          text: REJECTED_REASONING_FALLBACK,
          // An ordered entry's placeholder block sorts last, so the entry stays ordered and the rules below run again.
          ...(ordered ? { blockIndex: maxBlockIndex(original) + 1 } : {}),
        },
      ];
    }
    result[index] = applyOrderedAssistantRules({ ...message, content });
  }
  return result;
}

export function repairReasoningHistoryAfterRejection(
  projectedMessages: ModelInputMessage[],
  error: unknown,
  providerKind: AiSdkProviderKind,
): ModelInputMessage[] | undefined {
  // What the caller passes in is already a copy structure-normalized at the logical request entry. Here only rejection cleanup runs,
  // never the structure passes again (spec: structure normalization runs once per logical request).
  let repaired: ModelInputMessage[];
  if (providerKind === "anthropic" && isThinkingSignatureRejection(error)) {
    repaired = removeRejectedReasoning(projectedMessages);
  } else if (providerKind === "openai" && isOpenAiEncryptedReasoningRejection(error)) {
    repaired = removeOpenAiEncryptedReasoning(projectedMessages);
  } else {
    return undefined;
  }
  return repaired === projectedMessages ? undefined : repaired;
}

/**
 * Fix reason: after ciphertext is carried back, an API Key switched to another organization, a gateway routed to another upstream account, or ciphertext expired after an idle session,
 * the upstream always rejects; with Provider/model identity unchanged, cross-model rules cannot catch it, and every later request (including compact) replays the same
 * ciphertext and fails. The Responses API gives a structured error code; some compatible gateways carry no code, so only the two confirmed original texts are matched.
 */
export function isOpenAiEncryptedReasoningRejection(error: unknown): boolean {
  const unwrapped = unwrapRetryError(error);
  // A non-2xx with a standard error body is first normalized into ProviderBusinessError, with the status code at responseStatus.
  if (getHttpResponseStatus(unwrapped) !== 400) return false;
  // Reuses failure classification's unified read entry: it covers ProviderBusinessError, AI SDK parsed errors, and raw error bodies alike.
  if (
    inspectProviderFailure(unwrapped).providerErrorCode === OPENAI_INVALID_ENCRYPTED_CONTENT_CODE
  ) {
    return true;
  }
  const message = errorMessage(unwrapped).toLowerCase();
  return (
    ENCRYPTED_CONTENT_NAMES.some((name) => message.includes(name)) &&
    ENCRYPTED_CONTENT_REJECTION_PHRASES.some((phrase) => message.includes(phrase))
  );
}

export function isThinkingSignatureRejection(error: unknown): boolean {
  const unwrapped = unwrapRetryError(error);
  if (getStatusCode(unwrapped) !== 400) return false;

  // The Provider gave this 400 no dedicated error code; only the confirmed narrowed copy is matched here,
  // so other invalid_request cases are not mistaken for fixable history and retried.
  // Fix reason: the gateway-forwarded original is "Invalid \`signature\` in \`thinking\` block ... bound to a different
  // conversation"; the backticks break up "invalid signature", the old substring match could not recognize it, the strip retry never fired,
  // and every later request in the session failed. Now both the original and the backtick-stripped text are checked (the \`thinking\` spelling must be judged from the original),
  // and both phrasings of a thinking block bound to another conversation are recognized.
  const message = errorMessage(unwrapped).toLowerCase();
  const plain = message.replaceAll("`", "");
  if (plain.includes("signature in thinking block")) return true;
  if (
    message.includes("bound to a different conversation") ||
    message.includes("not created in this conversation")
  )
    return true;

  const namesThinkingBlock =
    plain.includes("thinking block") ||
    message.includes("`thinking`") ||
    message.includes("redacted_thinking");
  const namesSignatureFailure =
    plain.includes("cannot be modified") || plain.includes("invalid signature");
  return namesThinkingBlock && namesSignatureFailure;
}

/** Diagnostic fields for signature-rejection retry logs: the provider's original text (truncated) and the prefix-mismatch response header.*/
export function thinkingSignatureRejectionEvidence(
  error: unknown,
  responseHeaders: Record<string, string> | undefined,
): { providerMessage: string; thinkingPrefixMismatch?: string } {
  const prefixMismatch = Object.entries(responseHeaders ?? {}).find(
    ([name]) => name.toLowerCase() === THINKING_PREFIX_MISMATCH_HEADER,
  )?.[1];
  return {
    providerMessage: errorMessage(unwrapRetryError(error)).slice(
      0,
      REJECTION_PROVIDER_MESSAGE_MAX_CHARS,
    ),
    ...(prefixMismatch ? { thinkingPrefixMismatch: prefixMismatch } : {}),
  };
}

function removeCrossModelReasoning(
  messages: ModelInputMessage[],
  targetModel: { modelId: ModelId; providerId: ModelProviderId } | undefined,
  isModelBound: (block: ModelReasoningContentBlock) => boolean,
): ModelInputMessage[] {
  if (!targetModel) return messages;

  return filterReasoningBlocks(messages, (block, message) => {
    if (!message.providerId || !message.modelId) return false;
    if (
      message.modelId === targetModel.modelId &&
      areReasoningProvidersCompatible(message.providerId, targetModel.providerId)
    ) {
      return false;
    }
    return isModelBound(block);
  });
}

/**
 * OpenAI Responses now carries back encrypted reasoning. The ciphertext is bound to the model and service that generated it, so after a model or Provider switch the upstream
 * cannot validate it; the same identity rule as signed reasoning applies, deleting it after a switch, and ciphertext before the fix mark is deleted by the fix-retry rule too.
 * Anthropic's other structure normalization does not apply to Responses.
 */
export function normalizeOpenAiReasoningHistory(
  messages: ModelInputMessage[],
  targetModel: { modelId: ModelId; providerId: ModelProviderId },
): ModelInputMessage[] {
  const compatibleHistory = removeCrossModelReasoning(
    messages,
    targetModel,
    hasOpenAiEncryptedReasoning,
  );
  return removeReasoningBeforeRepairMarker(compatibleHistory, removeOpenAiEncryptedReasoning);
}

// Only blocks carrying ciphertext are deleted; the remaining segments of the same itemId are removed by the transform's per-itemId rule. Responses accepts an
// assistant turn with no output items, so no placeholder text needs filling the way Anthropic does.
function removeOpenAiEncryptedReasoning(messages: ModelInputMessage[]): ModelInputMessage[] {
  return filterReasoningBlocks(messages, hasOpenAiEncryptedReasoning);
}

function areReasoningProvidersCompatible(
  source: ModelProviderId,
  target: ModelProviderId,
): boolean {
  return (
    source === target ||
    REASONING_PROVIDER_GROUPS.some((group) => group.includes(source) && group.includes(target))
  );
}

function filterReasoningBlocks(
  messages: ModelInputMessage[],
  shouldRemove: (block: ModelReasoningContentBlock, message: ModelInputMessage) => boolean,
): ModelInputMessage[] {
  let result: ModelInputMessage[] | undefined;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;

    const content = message.content.filter(
      (block) => block.type !== "reasoning" || !shouldRemove(block, message),
    );
    if (content.length === message.content.length) continue;

    result ??= messages.slice();
    // Only reasoning blocks are filtered here, preserving message order and structure; structure repair is handled by a separate stage.
    result[index] = { ...message, content };
  }

  return result ?? messages;
}

function removeTrailingReasoning(messages: ModelInputMessage[]): ModelInputMessage[] {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || !Array.isArray(last.content)) return messages;

  const items = orderedMessageItems(last);
  if (items) {
    // Ordered entries delete trailing consecutive thinking blocks in request order, without rerunning per-block merging.
    let end = items.length;
    while (end > 0 && isReasoningItem(items[end - 1])) end -= 1;
    if (end === items.length) return messages;
    const result = messages.slice();
    result[result.length - 1] = withOrderedItems(last, items.slice(0, end));
    return result;
  }

  let end = last.content.length;
  while (end > 0 && last.content[end - 1]?.type === "reasoning") {
    end -= 1;
  }
  if (end === last.content.length) return messages;

  const result = messages.slice();
  result[result.length - 1] = {
    ...last,
    content: last.content.slice(0, end),
  };
  return result;
}

/** An ordered assistant entry's blocks in request order (the same function transform uses), otherwise undefined.*/
function orderedMessageItems(message: ModelInputMessage): OrderedAssistantItem[] | undefined {
  return message.role === "assistant" && Array.isArray(message.content)
    ? orderedAssistantItems(message.content, message.toolCalls)
    : undefined;
}

/** Only deletes or moves blocks, never merges them. Returns the original object when nothing changed, letting the caller tell whether the request was rewritten.*/
function applyOrderedAssistantRules(message: ModelInputMessage): ModelInputMessage {
  const items = orderedMessageItems(message);
  if (!items) return message;
  const next = foldOrderedItems(items);
  return next.length === items.length && next.every((item, index) => item === items[index])
    ? message
    : withOrderedItems(message, next);
}

// Blocks are added in arrival order, and rules a and b run on "existing result + new block" per addition.
// Fix reason: running once over the whole entry left a tool that should have moved back in place when a thinking block appeared last,
// and trailing whitespace survived because of thinking blocks added later, unlike per-block merging (E2E I76 shapes P 1 A 2 B, P A W B 1).
function foldOrderedItems(items: OrderedAssistantItem[]): OrderedAssistantItem[] {
  let result: OrderedAssistantItem[] = [];
  for (const item of items) {
    result =
      result.length === 0 ? [item] : moveToolUsesToEnd(filterWhitespaceText([...result, item]));
  }
  return result;
}

// Rule a: drop pure-whitespace text blocks, keeping them when both neighbors are thinking blocks; abandon this filtering when only thinking blocks remain.
function filterWhitespaceText(items: OrderedAssistantItem[]): OrderedAssistantItem[] {
  const filtered = items.filter((item, index) => {
    if (item.kind !== "content" || item.block.type !== "text") return true;
    if (item.block.text.length === 0 || item.block.text.trim() !== "") return true;
    return isReasoningItem(items[index - 1]) && isReasoningItem(items[index + 1]);
  });
  return filtered.some((item) => !isReasoningItem(item)) ? filtered : items;
}

// Rule b: when non-tool blocks still follow the first tool_use, move tool_use to the end keeping relative order;
// keep the original order when the entry has "thinking -> tool_use(s) -> thinking". Moving only tool_use does not affect thinking signatures.
function moveToolUsesToEnd(items: OrderedAssistantItem[]): OrderedAssistantItem[] {
  let seenTool = false;
  let nonToolAfterTool = false;
  let previousContentIsReasoning = false;
  let toolSincePreviousContent = false;
  for (const item of items) {
    if (item.kind === "tool") {
      seenTool = true;
      toolSincePreviousContent = true;
      continue;
    }
    if (seenTool) nonToolAfterTool = true;
    const reasoning = isReasoningItem(item);
    if (reasoning && previousContentIsReasoning && toolSincePreviousContent) return items;
    previousContentIsReasoning = reasoning;
    toolSincePreviousContent = false;
  }
  if (!nonToolAfterTool) return items;
  return [
    ...items.filter((item) => item.kind !== "tool"),
    ...items.filter((item) => item.kind === "tool"),
  ];
}

// Renumbers in the new order; after transform ordering the same order results. Only the request copy changes, never canonical history.
function withOrderedItems(
  message: ModelInputMessage,
  items: OrderedAssistantItem[],
): ModelInputMessage {
  const content: ModelMessageContentBlock[] = [];
  const toolCalls: NonNullable<ModelInputMessage["toolCalls"]> = [];
  items.forEach((item, blockIndex) => {
    if (item.kind === "content")
      content.push({ ...item.block, blockIndex } as ModelMessageContentBlock);
    else toolCalls.push({ ...item.call, blockIndex });
  });
  return {
    ...message,
    content,
    ...(message.toolCalls ? { toolCalls } : {}),
  };
}

function isReasoningItem(item: OrderedAssistantItem | undefined): boolean {
  return item?.kind === "content" && item.block.type === "reasoning";
}

function maxBlockIndex(message: ModelInputMessage): number {
  const contentIndices = Array.isArray(message.content)
    ? message.content.map((block) => ("blockIndex" in block ? (block.blockIndex ?? -1) : -1))
    : [];
  const toolIndices = (message.toolCalls ?? []).map((call) => call.blockIndex ?? -1);
  return Math.max(-1, ...contentIndices, ...toolIndices);
}

function mapMessages(
  messages: ModelInputMessage[],
  map: (message: ModelInputMessage) => ModelInputMessage,
): ModelInputMessage[] {
  let result: ModelInputMessage[] | undefined;
  messages.forEach((message, index) => {
    const next = map(message);
    if (next === message) return;
    result ??= messages.slice();
    result[index] = next;
  });
  return result ?? messages;
}

// A reply that is not last, has no tool calls, and has empty or whitespace-only content gets \`(no content)\` filled in; the reply is not deleted.
// A core-projected request normally never gets here: no-visible-content replies are already deleted, and empty replies kept as estimate anchors are stored as empty strings,
// and only arrays are handled here. Mostly caller-assembled messages (MCP Apps sampling) carry such content.
function repairEmptyAssistantContent(messages: ModelInputMessage[]): ModelInputMessage[] {
  let result: ModelInputMessage[] | undefined;

  for (let index = 0; index < messages.length - 1; index += 1) {
    const message = messages[index]!;
    if (
      message.role !== "assistant" ||
      !Array.isArray(message.content) ||
      !message.content.every((block) => block.type === "text" && block.text.trim().length === 0) ||
      hasToolCalls(message)
    ) {
      continue;
    }

    result ??= messages.slice();
    result[index] = {
      ...message,
      content: [{ type: "text", text: EMPTY_ASSISTANT_CONTENT_FALLBACK }],
    };
  }

  return result ?? messages;
}

function isSignedOrRedactedReasoning(block: ModelReasoningContentBlock): boolean {
  const anthropic = anthropicOptions(block.providerOptions);
  return (
    (typeof anthropic.signature === "string" && anthropic.signature.length > 0) ||
    typeof anthropic.redactedData === "string"
  );
}

function hasToolCalls(message: ModelInputMessage): boolean {
  return (message.toolCalls?.length ?? 0) > 0;
}

function anthropicOptions(providerOptions: unknown): Record<string, unknown> {
  if (!providerOptions || typeof providerOptions !== "object" || Array.isArray(providerOptions)) {
    return {};
  }
  const anthropic = (providerOptions as Record<string, unknown>).anthropic;
  return anthropic && typeof anthropic === "object" && !Array.isArray(anthropic)
    ? (anthropic as Record<string, unknown>)
    : {};
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }
  return String(error ?? "");
}
