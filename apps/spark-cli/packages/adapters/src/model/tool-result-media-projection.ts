import type { ModelMessage as AiSdkModelMessage } from "ai";
import {
  getUnsupportedModelInputMediaKind,
  modelMessageContentToText,
  type ModelInputFormat,
  type ModelMessageContent,
  type ModelMessageContentBlock,
} from "@spark/contracts";
import { containsOfficialCuaImageRefCredentialText } from "@spark/cua/frame-contract";
import { dataUrlToDataContent, unsupportedInputMediaText } from "./media-transform-policy.js";

type AiSdkUserContent = Extract<AiSdkModelMessage, { role: "user" }>["content"];
type AiSdkUserContentParts = Extract<AiSdkUserContent, unknown[]>;

interface ToolResultMediaProjectionOptions {
  apiFormat?: string;
  providerKind?: "openai" | "anthropic" | "openai-compatible" | "gateway" | "custom";
  stripMedia?: boolean;
  inputFormat?: ModelInputFormat;
  toolName: string;
}

const CHAT_STYLE_TOOL_RESULT_PROVIDER_KINDS = new Set(["openai-compatible", "gateway"]);
const TOOL_RESULT_MEDIA_INTRO_PREFIX = "Tool result media from";

export function shouldTextifyStructuredToolResults(
  options: Pick<ToolResultMediaProjectionOptions, "apiFormat" | "providerKind">,
): boolean {
  if (options.apiFormat !== undefined) {
    return options.apiFormat === "openai-chat-completions";
  }
  // Root cause: the openai kind uses the Responses API; judging by the broad OpenAI-like family would
  // misproject it as Chat Completions' tool text + synthetic user. Without an explicit format, fall back only for
  // providers that genuinely use Chat-style results; an explicit apiFormat still has top priority.
  return (
    options.providerKind !== undefined &&
    CHAT_STYLE_TOOL_RESULT_PROVIDER_KINDS.has(options.providerKind)
  );
}

/**
 * Whether a tool result contains video media. The AI SDK tool result part has no video variant (beyond image-data
 * only file-data/pdf is supported), so a video-carrying tool result in every provider kind (including anthropic)
 * must go through textify + trailing user part projection, or the video content is lost at the wire boundary.
 */
export function toolResultHasVideoMedia(content: ModelMessageContent): boolean {
  if (typeof content === "string") return false;
  return content.some((block) => block.type === "video");
}

/**
 * Pairing rule (producer-predicate driven): a text block immediately after a media block whose content is a protected media
 * credential (a producer-issued image_ref etc.) counts as that media's paired text.
 * When the provider projection defers media into a separate user message (openai-like textify), the paired
 * text must defer with it, keeping order: left inside the tool text, the model would see "the referencing text" and
 * "the referenced media" as two different messages, very easy to mispair in multi-frame scenes.
 * Ordinary text (explanations, summaries) is not a credential and does not pair: generic tools' media semantics stay
 * unchanged; credential judgment is part of the producer frame contract, referenced by the host via frame-contract.
 * Producer canonical order is image-first (raster first, image_ref right after).
 * Pair lookup reads a credential's authority backward from the image, never relying on provider-specific truncation behavior.
 */
type PairedTextOptions = Pick<ToolResultMediaProjectionOptions, "stripMedia" | "inputFormat">;

function isPairedTextBlock(
  content: ModelMessageContentBlock[],
  index: number,
  options: PairedTextOptions,
): boolean {
  const block = content[index];
  if (block?.type !== "text" || block.text.trim().length === 0) return false;
  // Only producer-issued media credentials pair; pairing any adjacent text would change every tool's
  // generic media semantics (an adjacent caption of an ordinary screenshot/file preview is not media).
  if (!containsOfficialCuaImageRefCredentialText(block.text)) return false;
  // Skipping blank text to find an earlier image would break the producer-mandated image -> image_ref
  // direct adjacency, and could re-authorize a frame_ref already split by an inserted block.
  const candidate = content[index - 1];
  return (
    candidate !== undefined &&
    contentBlockToUserMediaParts(candidate, {
      ...options,
      toolName: "",
    }).length > 0
  );
}

function pairedTextIndexes(
  content: ModelMessageContentBlock[],
  options: PairedTextOptions,
): Set<number> {
  // Under stripMedia the media is not deferred (toToolResultMediaUserParts returns empty directly),
  // so the paired omission must not run first: the text would vanish from the tool output without appearing in any message.
  if (options.stripMedia === true) return new Set();
  const paired = new Set<number>();
  for (let index = 0; index < content.length; index += 1) {
    if (isPairedTextBlock(content, index, options)) paired.add(index);
  }
  return paired;
}

export function toStructuredToolResultText(
  content: ModelMessageContent,
  options: Pick<ToolResultMediaProjectionOptions, "inputFormat"> = {},
): string {
  if (typeof content === "string") return content;
  const paired = pairedTextIndexes(content, options);
  return modelMessageContentToText(
    content.map((block, index) => {
      // The paired text defers together with the media (see toToolResultMediaUserParts) and is omitted here
      // so the model does not see two copies of the referencing text in one request.
      if (paired.has(index)) return { type: "text", text: "" };
      const unsupportedText = unsupportedInputMediaText(block, options.inputFormat);
      return unsupportedText ? { type: "text", text: unsupportedText } : block;
    }),
  );
}

export function toToolResultMediaUserParts(
  content: ModelMessageContent,
  options: ToolResultMediaProjectionOptions,
): AiSdkUserContentParts {
  if (typeof content === "string" || options.stripMedia) return [];
  const blocks = content;
  const paired = pairedTextIndexes(blocks, options);

  const parts: AiSdkUserContentParts = [
    {
      type: "text",
      text: `${TOOL_RESULT_MEDIA_INTRO_PREFIX} ${options.toolName}:`,
    },
  ];
  // The separator only splits "two consecutive paired texts". The old criterion was parts.length > 1, which implicitly assumed paired
  // text always enqueued first (the old text-first layout); after the producer switched to image-first, raster
  // enqueues first, and that criterion would insert a stray empty text block between an image and its image_ref.
  let lastPushedWasPairedText = false;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    if (block.type === "text" && paired.has(index)) {
      // The paired text enters the deferred message together with the adjacent media, keeping original order.
      if (lastPushedWasPairedText) parts.push({ type: "text", text: "\n\n" });
      parts.push({ type: "text", text: block.text });
      lastPushedWasPairedText = true;
      continue;
    }
    const mediaParts = contentBlockToUserMediaParts(block, options);
    if (mediaParts.length === 0) continue;
    parts.push(...mediaParts);
    lastPushedWasPairedText = false;
  }
  return parts.length > 1 ? parts : [];
}

function contentBlockToUserMediaParts(
  block: ModelMessageContentBlock,
  options: ToolResultMediaProjectionOptions,
): AiSdkUserContentParts {
  switch (block.type) {
    case "image": {
      if (options.inputFormat && getUnsupportedModelInputMediaKind(block, options.inputFormat)) {
        return [];
      }
      const data = dataUrlToDataContent(block.dataUrl);
      if (!data) return [];
      return [{ type: "image", image: data.data, mediaType: block.mediaType }];
    }

    case "video": {
      if (options.inputFormat && getUnsupportedModelInputMediaKind(block, options.inputFormat)) {
        return [];
      }
      const data = dataUrlToDataContent(block.dataUrl);
      if (!data) return [];
      // Same as the user-message side: a video/* file part goes to the patched provider package to become a video_url / video block.
      return [{ type: "file", data: data.data, mediaType: block.mediaType }];
    }

    case "file": {
      if (block.text !== undefined && block.text.length > 0) return [];
      if (options.inputFormat && getUnsupportedModelInputMediaKind(block, options.inputFormat)) {
        return [];
      }
      const data = block.dataUrl ? dataUrlToDataContent(block.dataUrl) : undefined;
      if (!data) return [];
      return [
        {
          type: "file",
          data: data.data,
          filename: block.name,
          mediaType: block.mediaType,
        },
      ];
    }

    case "text":
    case "reasoning":
    case "tool_reference":
    case "resource_link":
      return [];
  }
}

/**
 * The generic fail-closed guard (a coordinate-frame reference must never reach the model as "reference present, raster absent"):
 * when a structured tool result carries frame-reference text (such as CUA image_ref's exact JSON) while its media
 * cannot be delivered (model unsupported, or stripMedia), the whole result must be turned into an error: placeholder substitution
 * would leave an actionable reference, inducing the model to act on coordinates of a picture it never saw. The rule depends only on
 * the structural combination "reference text + undeliverable media", with no awareness of specific tools.
 */
export function undeliverableFrameReferenceText(
  content: ModelMessageContent,
  options: Pick<ToolResultMediaProjectionOptions, "stripMedia" | "inputFormat">,
): string | undefined {
  if (!Array.isArray(content)) return undefined;
  // The same inline-scan detector as MCP normalization/hooks: wrapping an image_ref inside explanatory text
  // cannot bypass fail-closed (the safety boundary does not depend on payload shape).
  const frameReferenceIndexes = content.flatMap((block, index) =>
    block.type === "text" && containsOfficialCuaImageRefCredentialText(block.text) ? [index] : [],
  );
  if (frameReferenceIndexes.length === 0) return undefined;
  const unavailable =
    "This tool returned a coordinate frame reference without a deliverable raster. " +
    "No image_ref or raster was exposed; do not use frame-bound coordinates. " +
    "Switch to an image-capable model and capture a new raster first.";
  if (options.stripMedia === true) return unavailable;
  // Every credential must have its deliverability independently satisfied by the raster directly before it; unrelated images
  // elsewhere in the result cannot vouch for an orphan ref.
  return frameReferenceIndexes.every((index) => isPairedTextBlock(content, index, options))
    ? undefined
    : unavailable;
}
