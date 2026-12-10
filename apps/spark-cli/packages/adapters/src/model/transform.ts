// ============================================================
// Vercel AI SDK protocol transforms
// ============================================================

import { type ModelMessage as AiSdkModelMessage, type ToolResultPart } from "ai";
import {
  ModelErrorCode,
  isBlockIndex,
  modelMessageContentToText,
  type ModelCacheControl,
  type ModelInputMessage,
  type ModelInputFormat,
  type ModelMessageContent,
  type ModelMessageContentBlock,
} from "@spark/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import { providerOptionsForReasoningBlock } from "./anthropic-reasoning-metadata.js";
import {
  shouldTextifyStructuredToolResults,
  toStructuredToolResultText,
  undeliverableFrameReferenceText,
  toToolResultMediaUserParts,
  toolResultHasVideoMedia,
} from "./tool-result-media-projection.js";
import { dataUrlToDataContent, unsupportedInputMediaText } from "./media-transform-policy.js";
import { normalizeOpenAiCompatibleSystemMessages } from "./system-message-compat.js";

export interface AiSdkMessageTransformOptions {
  toolSearchEnabled?: boolean;
  apiFormat?: string;
  providerOptions?: Record<string, unknown>;
  providerKind?: "openai" | "anthropic" | "openai-compatible" | "gateway" | "custom";
  stripMedia?: boolean;
  inputFormat?: ModelInputFormat;
}

type AiSdkAssistantMessage = Extract<AiSdkModelMessage, { role: "assistant" }>;
type AiSdkAssistantContent = AiSdkAssistantMessage["content"];
type AiSdkAssistantContentPart = Extract<AiSdkAssistantContent, unknown[]>[number];
type AiSdkToolResultOutput = ToolResultPart["output"];
type AiSdkProviderOptions = NonNullable<
  Extract<AiSdkModelMessage, { role: "system" }>["providerOptions"]
>;

export function toAiSdkMessages(
  messages: ModelInputMessage[],
  options: AiSdkMessageTransformOptions = {},
): AiSdkModelMessage[] {
  const normalizedMessages =
    options.providerKind === "openai-compatible"
      ? normalizeOpenAiCompatibleSystemMessages(messages)
      : messages;
  const isOpenAiResponsesStatelessReplay = isOpenAiResponsesStatelessReplayBoundary(options);

  const transformedMessages: AiSdkModelMessage[] = [];
  let pendingToolMediaParts: Extract<AiSdkUserContent, unknown[]> = [];
  const textifyStructuredToolResults = shouldTextifyStructuredToolResults(options);
  const flushPendingToolMedia = () => {
    if (pendingToolMediaParts.length === 0) return;
    transformedMessages.push({ role: "user", content: pendingToolMediaParts });
    pendingToolMediaParts = [];
  };

  for (const message of normalizedMessages) {
    if (message.role !== "tool") {
      flushPendingToolMedia();
    }

    switch (message.role) {
      case "system":
        transformedMessages.push({
          role: "system",
          content: modelMessageContentToText(message.content),
          ...providerOptionsForCacheControl(message.cacheControl),
        });
        break;

      case "user":
        transformedMessages.push({
          role: "user",
          content: toAiSdkUserContent(message.content, options),
          ...providerOptionsForCacheControl(message.cacheControl),
        });
        break;

      case "assistant": {
        const content = toAiSdkAssistantContent(message.content, message.toolCalls, options);
        transformedMessages.push({
          role: "assistant",
          content: isOpenAiResponsesStatelessReplay
            ? toOpenAiResponsesReplayContent(content, options)
            : content,
          ...providerOptionsForCacheControl(message.cacheControl),
        });
        break;
      }

      case "tool": {
        if (!message.toolCallId || message.toolName === undefined) {
          throw new AiSdkModelAdapterError(
            ModelErrorCode.InvalidModelRequest,
            "Tool model messages require toolCallId and toolName",
            { context: { role: message.role } },
          );
        }
        const toolName = projectToolNameForProvider(message.toolName, options);
        // A tool result containing video forces textify + trailing projection on every provider kind:
        // the AI SDK tool result part has no video variant, and the anthropic inline path loses video content too.
        const messageTextifyToolResult =
          textifyStructuredToolResults || toolResultHasVideoMedia(message.content);

        // The generic fail-closed: a frame-reference result is wholly turned into an error when its media cannot be delivered (constraint:
        // reference text must not co-occur with a "media unavailable" placeholder, or an actionable frame_id would induce
        // the model to act on coordinates of a picture it never saw).
        const frameReferenceFailure = undeliverableFrameReferenceText(message.content, options);

        const toolMediaParts =
          frameReferenceFailure === undefined &&
          messageTextifyToolResult &&
          message.isError !== true
            ? toToolResultMediaUserParts(message.content, {
                ...options,
                toolName,
              })
            : [];
        transformedMessages.push({
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: message.toolCallId,
              toolName,
              // When the SDK merges consecutive tool messages it keeps only the first one's providerOptions;
              // cache markers must follow their concrete result block, avoiding a batch-end marker getting lost or moved onto another result.
              ...providerOptionsForCacheControl(message.cacheControl),
              output: frameReferenceFailure
                ? { type: "error-text", value: frameReferenceFailure }
                : toAiSdkToolResultOutput(
                    message.content,
                    options,
                    message.isError === true,
                    messageTextifyToolResult,
                  ),
            },
          ],
        });
        pendingToolMediaParts.push(...toolMediaParts);
        break;
      }
    }
  }

  flushPendingToolMedia();
  return transformedMessages;
}

type AiSdkUserContent = Extract<AiSdkModelMessage, { role: "user" }>["content"];

function toAiSdkToolResultOutput(
  content: ModelMessageContent,
  options: AiSdkMessageTransformOptions,
  isError = false,
  textifyStructuredContent = false,
): AiSdkToolResultOutput {
  if (isError) {
    return { type: "error-text", value: modelMessageContentToText(content) };
  }

  if (typeof content === "string") return { type: "text", value: content };

  const hasToolReferences = content.some((block) => block.type === "tool_reference");
  if (textifyStructuredContent && !hasToolReferences) {
    return { type: "text", value: toStructuredToolResultText(content, options) };
  }

  if (options.stripMedia && !hasToolReferences) {
    return { type: "text", value: modelMessageContentToText(content) };
  }

  // A tool reference is not media: media degradation must not turn a reference into name text, or the server cannot expand the definition.
  const value = content.flatMap((block) => {
    if (block.type !== "tool_reference" && (textifyStructuredContent || options.stripMedia)) {
      const text = textifyStructuredContent
        ? toStructuredToolResultText([block], options)
        : modelMessageContentToText([block]);
      return text ? [{ type: "text" as const, text }] : [];
    }
    return contentBlockToAiSdkToolResultParts(block, options);
  });
  return value.length > 0
    ? { type: "content", value }
    : { type: "text", value: modelMessageContentToText(content) };
}

function contentBlockToAiSdkToolResultParts(
  block: ModelMessageContentBlock,
  options: AiSdkMessageTransformOptions,
): Extract<AiSdkToolResultOutput, { type: "content" }>["value"] {
  switch (block.type) {
    case "text":
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];

    case "tool_reference":
      if (options.providerKind !== "anthropic" || !options.toolSearchEnabled) {
        throw new AiSdkModelAdapterError(
          ModelErrorCode.InvalidModelRequest,
          "Tool references require active Anthropic ToolSearch",
        );
      }
      return [
        {
          type: "custom",
          providerOptions: { anthropic: { type: "tool-reference", toolName: block.toolName } },
        },
      ];

    case "reasoning":
      return [];

    case "image": {
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      const data = dataUrlToDataContent(block.dataUrl);
      if (!data) {
        return [
          { type: "text", text: "ERROR: Image file is empty or corrupted. Inform the user." },
        ];
      }
      return [{ type: "image-data", data: data.data, mediaType: block.mediaType }];
    }

    case "video": {
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      // The AI SDK tool result part has no video variant: video media is uniformly split by tool-result-media-projection
      // into a trailing user part (toolResultHasVideoMedia forces textify for video-carrying tool results on every
      // provider kind); no inline part is produced here.
      return [];
    }

    case "file": {
      if (block.text !== undefined && block.text.length > 0) {
        return [{ type: "text", text: block.text }];
      }
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      const data = block.dataUrl ? dataUrlToDataContent(block.dataUrl) : undefined;
      if (data) {
        return [
          {
            type: "file-data",
            data: data.data,
            mediaType: block.mediaType,
            ...(block.name ? { filename: block.name } : {}),
          },
        ];
      }
      return [{ type: "text", text: modelMessageContentToText([block]) }];
    }

    case "resource_link":
      return [{ type: "text", text: modelMessageContentToText([block]) }];
  }
}

function toAiSdkAssistantContent(
  content: ModelMessageContent,
  toolCalls: ModelInputMessage["toolCalls"],
  options: AiSdkMessageTransformOptions,
): AiSdkAssistantContent {
  if (typeof content === "string" && !toolCalls?.length) {
    return content;
  }
  const toToolCallPart = (toolCall: ModelInputToolCall): AiSdkAssistantContentPart => ({
    type: "tool-call",
    toolCallId: toolCall.id,
    toolName: projectToolNameForProvider(toolCall.name, options),
    input: toolCall.input,
  });

  const ordered =
    typeof content === "string" ? undefined : orderedAssistantItems(content, toolCalls);
  if (ordered) {
    // Ordered entries (docs/design/v2/model/assistant-block-order.md): content blocks and tool calls are output in orderedAssistantItems order.
    // Only the order changes, blocks are never merged; blockIndex does not enter the request.
    return ordered.flatMap((item) =>
      item.kind === "content"
        ? contentBlockToAiSdkAssistantParts(item.block, options)
        : [toToolCallPart(item.call)],
    );
  }

  const toolCallParts = toolCalls?.map(toToolCallPart) ?? [];
  const contentParts =
    typeof content === "string"
      ? content.length > 0
        ? [{ type: "text" as const, text: content }]
        : []
      : content.flatMap((block) => contentBlockToAiSdkAssistantParts(block, options));

  return [...contentParts, ...toolCallParts];
}

type ModelInputToolCall = NonNullable<ModelInputMessage["toolCalls"]>[number];

/** One block in an ordered entry: a content block or a tool call, with its blockIndex.*/
export type OrderedAssistantItem =
  | { kind: "content"; block: ModelMessageContentBlock; blockIndex: number }
  | { kind: "tool"; call: ModelInputToolCall; blockIndex: number };

/**
 * Ordered entries (docs/design/v2/model/assistant-block-order.md): when blockIndexes of content blocks and tool calls are all valid,
 * returns blocks stably sorted by blockIndex, content blocks first on ties; otherwise returns undefined.
 * Both request ordering and the Anthropic rules (reasoning-history-normalization.ts) use it, keeping judgment and order consistent on both sides.
 */
export function orderedAssistantItems(
  content: readonly ModelMessageContentBlock[],
  toolCalls: ModelInputMessage["toolCalls"],
): OrderedAssistantItem[] | undefined {
  const items: OrderedAssistantItem[] = [];
  for (const block of content) {
    const blockIndex = "blockIndex" in block ? block.blockIndex : undefined;
    if (!isBlockIndex(blockIndex)) return undefined;
    items.push({ kind: "content", block, blockIndex });
  }
  for (const call of toolCalls ?? []) {
    if (!isBlockIndex(call.blockIndex)) return undefined;
    items.push({ kind: "tool", call, blockIndex: call.blockIndex });
  }
  return items.sort((left, right) => left.blockIndex - right.blockIndex);
}

function contentBlockToAiSdkAssistantParts(
  block: ModelMessageContentBlock,
  options: AiSdkMessageTransformOptions,
): AiSdkAssistantContentPart[] {
  switch (block.type) {
    case "tool_reference":
      throw new AiSdkModelAdapterError(
        ModelErrorCode.InvalidModelRequest,
        "Tool references must appear inside tool results",
      );
    case "text":
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];

    case "reasoning": {
      // A streaming reasoning shell with no text and no provider metadata would be
      // mistaken for valid thinking by Anthropic metadata completion during history replay; only exact shells are removed at the request projection boundary.
      if (block.text.length === 0 && Object.keys(block.providerOptions ?? {}).length === 0) {
        return [];
      }
      const providerOptions = providerOptionsForReasoningBlock(block, options);

      return [
        {
          type: "reasoning",
          text: block.text,
          ...providerOptions,
        } as AiSdkAssistantContentPart,
      ];
    }

    case "image":
    case "video":
    case "file":
    case "resource_link": {
      const text = modelMessageContentToText([block]);
      return text.length > 0 ? [{ type: "text", text }] : [];
    }
  }
}

function isOpenAiResponsesStatelessReplayBoundary(options: AiSdkMessageTransformOptions): boolean {
  if (options.providerKind !== "openai") return false;
  if (resolveApiFormat(options) !== "openai-responses") return false;
  const openaiOptions = objectRecord(options.providerOptions?.openai);
  if (typeof openaiOptions.previousResponseId === "string") return false;
  if (typeof openaiOptions.conversation === "string") return false;
  return true;
}

/**
 * The reasoning rule for Responses stateless replay, done in one pass over parts already in request order.
 * 1. Keep by itemId: one reasoning item can split into multiple summary segments, and only the last segment carries ciphertext when streaming; if any segment of this assistant
 *    item has non-empty ciphertext, all its segments are kept, and the SDK merges them into one reasoning. An item without ciphertext
 *    is deleted: the SDK deletes null ciphertext too, but every request then emits a warn-level SDK warning (legacy history, endpoints that return no ciphertext
 *    would produce as many warnings as messages); empty-string ciphertext the SDK does not delete and sends as-is.
 *    store and the SDK read the same providerOptions.openai.store: when not false, the SDK sends reasoning with an itemId
 *    as an item_reference, and some compatible endpoints 5xx without previousResponseId, so all are deleted.
 * 2. Fix reason: a reasoning-only partial (a reply whose output tokens ran out during the reasoning phase and is kept for continuation) or a reply that stopped
 *    right after reasoning leaves no output item after the reasoning; Responses returns 400 with "provided without its required
 *    following item", and it is not a ciphertext rejection, so the fix retry does not handle it and every later request in the session fails. These reasonings
 *    have no output depending on them, so the trailing reasoning is deleted; the rule is deterministic and the prefix stable.
 */
function toOpenAiResponsesReplayContent(
  content: AiSdkAssistantContent,
  options: AiSdkMessageTransformOptions,
): AiSdkAssistantContent {
  if (typeof content === "string") return content;
  const replayableItemIds = new Set<string>();
  if (objectRecord(options.providerOptions?.openai).store === false) {
    for (const part of content) {
      if (part.type !== "reasoning" || !hasOpenAiEncryptedReasoning(part)) continue;
      const itemId = openAiReasoningItemId(part.providerOptions);
      if (itemId !== undefined) replayableItemIds.add(itemId);
    }
  }
  const kept = content.filter((part) => {
    if (part.type !== "reasoning") return true;
    const itemId = openAiReasoningItemId(part.providerOptions);
    return itemId === undefined || replayableItemIds.has(itemId);
  });
  let end = kept.length;
  while (end > 0 && kept[end - 1]?.type === "reasoning") end -= 1;
  return kept.slice(0, end);
}

/**
 * This block carries replayable OpenAI encrypted reasoning. Empty string does not count: the SDK deletes only null ciphertext; an empty string is sent as-is and rejected upstream.
 * Replay filtering, cross-model deletion, and the ciphertext-rejected fix share this one judgment; both history blocks and request parts use it.
 */
export function hasOpenAiEncryptedReasoning(block: { providerOptions?: unknown }): boolean {
  const encrypted = objectRecord(
    objectRecord(block.providerOptions).openai,
  ).reasoningEncryptedContent;
  return typeof encrypted === "string" && encrypted.length > 0;
}

function resolveApiFormat(options: AiSdkMessageTransformOptions): string | undefined {
  if (typeof options.apiFormat === "string") return options.apiFormat;
  const apiFormat = options.providerOptions?.apiFormat;
  return typeof apiFormat === "string" ? apiFormat : undefined;
}

function projectToolNameForProvider(
  toolName: unknown,
  options: AiSdkMessageTransformOptions,
): string {
  if (typeof toolName !== "string") {
    throw new AiSdkModelAdapterError(
      ModelErrorCode.InvalidModelRequest,
      "Tool model messages require toolCallId and toolName",
    );
  }
  if (toolName.trim().length > 0) return toolName;

  const apiFormat = resolveApiFormat(options);
  if (apiFormat !== undefined) {
    return apiFormat === "anthropic-messages" ? toolName : "empty_tool_name";
  }

  // The OpenAI-compatible wire does not reliably accept an empty function name, but the original
  // name in history must stay for Anthropic replay; the placeholder value is generated only at the provider projection boundary.
  return options.providerKind === "anthropic" ? toolName : "empty_tool_name";
}

function openAiReasoningItemId(providerOptions: unknown): string | undefined {
  const openaiOptions = objectRecord(objectRecord(providerOptions).openai);
  return typeof openaiOptions.itemId === "string" && openaiOptions.itemId.length > 0
    ? openaiOptions.itemId
    : undefined;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const EMPTY_USER_CONTENT_FALLBACK = "(no content)";

function toAiSdkUserContent(
  content: ModelMessageContent,
  options: AiSdkMessageTransformOptions,
): AiSdkUserContent {
  // An attachment-only query may leave an empty user
  // content after the prompt attachment is split out, and a blank placeholder could be treated as a missing prompt after the provider trims. Only at the wire
  // serialization boundary is a fixed fallback used, avoiding rewriting session facts, the UI-visible query, and the title seed.
  if (typeof content === "string") return content || EMPTY_USER_CONTENT_FALLBACK;

  const parts = content.flatMap((block) => contentBlockToAiSdkUserParts(block, options));
  return parts.length > 0 ? parts : EMPTY_USER_CONTENT_FALLBACK;
}

function contentBlockToAiSdkUserParts(
  block: ModelMessageContentBlock,
  options: AiSdkMessageTransformOptions,
): Extract<AiSdkUserContent, unknown[]> {
  switch (block.type) {
    case "tool_reference":
      throw new AiSdkModelAdapterError(
        ModelErrorCode.InvalidModelRequest,
        "Tool references must appear inside tool results",
      );
    case "text":
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];

    case "reasoning":
      return block.text.length > 0 ? [{ type: "text", text: block.text }] : [];

    case "image": {
      if (options.stripMedia) {
        return [{ type: "text", text: modelMessageContentToText([block]) }];
      }
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      const data = dataUrlToDataContent(block.dataUrl);
      if (!data) {
        return [
          {
            type: "text",
            text: "ERROR: Image file is empty or corrupted. Inform the user.",
          },
        ];
      }
      return [{ type: "image", image: data.data, mediaType: block.mediaType }];
    }

    case "video": {
      if (options.stripMedia) {
        return [{ type: "text", text: modelMessageContentToText([block]) }];
      }
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      const data = dataUrlToDataContent(block.dataUrl);
      if (!data) {
        return [
          {
            type: "text",
            text: "ERROR: Video file is empty or corrupted. Inform the user.",
          },
        ];
      }
      // The AI SDK has no video part type; mediaType is a free string, and a video/* file part is converted by
      // the patched @ai-sdk/openai-compatible / @ai-sdk/anthropic into a video_url / video block.
      return [{ type: "file", data: data.data, mediaType: block.mediaType }];
    }

    case "file": {
      if (block.text !== undefined && block.text.length > 0) {
        return [{ type: "text", text: block.text }];
      }
      if (options.stripMedia) {
        return [{ type: "text", text: modelMessageContentToText([block]) }];
      }
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      if (unsupportedText) {
        return [
          {
            type: "text",
            text: unsupportedText,
          },
        ];
      }
      const data = block.dataUrl ? dataUrlToDataContent(block.dataUrl) : undefined;
      if (data) {
        return [
          {
            type: "file",
            data: data.data,
            filename: block.name,
            mediaType: block.mediaType,
          },
        ];
      }
      return [{ type: "text", text: modelMessageContentToText([block]) }];
    }

    case "resource_link":
      return [{ type: "text", text: modelMessageContentToText([block]) }];
  }
}

function providerOptionsForCacheControl(
  cacheControl: ModelCacheControl | undefined,
): { providerOptions: AiSdkProviderOptions } | Record<string, never> {
  if (!cacheControl) {
    return {};
  }

  return {
    providerOptions: {
      anthropic: {
        cacheControl: { ...cacheControl },
      },
    },
  };
}
