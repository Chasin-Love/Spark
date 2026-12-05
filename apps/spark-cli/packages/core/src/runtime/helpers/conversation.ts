import { productName } from "../../context/branding.js";
import { getConversationModelOnlyTurnTriggerSource, isBotInputClientId } from "@spark/shared";
import type { GenUiModelContext } from "@spark/shared/gen-ui";
import { attachGenUiContext } from "../../agent/message-history.js";
import { activeSessionMessages, modelMessageContentToText } from "../deps.js";
import { buildPromptAttachmentBlocks } from "../../system-reminder/prompt-attachment.js";
import {
  buildUserMessageEntries,
  isPastedInlineImageAttachment,
  promptAttachmentInputForResolvedAttachment,
  isFailedTextAttachmentPlaceholder,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type {
  MessageId,
  MessageWithParts,
  ModelMessageContent,
  ModelMessageContentBlock,
} from "../deps.js";
import type { ResolvedTurnAttachment, RunModelTextRequestOptions } from "../types.js";

/**
 * Hidden reminder records: announcements, batch hints, interruption markers and other model-only system_reminder records. They are model context,
 * not conversation messages: rewind anchor backtracking, turnNumber, the conversation pointer and fork selection fallback all skip them
 * (meta-user-context.md). Model-only input that opens a turn (goal continuation etc.) does not count.
 */
export function isHiddenReminderMessage(message: MessageWithParts): boolean {
  const semantics = message.info.semantics;
  return (
    message.info.role === "user" &&
    semantics?.kind === "system_reminder" &&
    semantics.uiVisibility === "hidden" &&
    getConversationModelOnlyTurnTriggerSource(message) === null
  );
}

export function getLatestActiveSessionMessageId(
  messages: MessageWithParts[],
  options: {
    branchCutAfterMessageId?: MessageId;
    rewindCreatedMessageId?: MessageId;
    rewindKeptMessageIds?: readonly MessageId[];
    rewindTargetMessageId?: MessageId;
  } = {},
): MessageId | undefined {
  const activeMessages = activeSessionMessages(messages, {
    ...options,
    includeCompactPreservedSegment: false,
  });

  for (let index = activeMessages.length - 1; index >= 0; index--) {
    const message = activeMessages[index]!;
    // Consistent with live: hidden reminders do not move the conversation pointer.
    if (isHiddenReminderMessage(message)) continue;
    if (message.info.role === "user" || message.info.role === "assistant") {
      return message.info.id;
    }
  }

  return undefined;
}

export function findLatestRealUserMessageIndex(
  messages: RunModelTextRequestOptions["messages"],
): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    // The provider projection passes the latest real user's request-local index before stripping metadata.
    // This is only the fallback when that index is missing, so a user-typed literal meta tag is not mistaken for runtime meta.
    if (message.role === "user" && !isMetaUserContextMessage(message)) {
      return index;
    }
  }
  return -1;
}

export function isMetaUserContextMessage(
  message: RunModelTextRequestOptions["messages"][number],
): boolean {
  return (
    message.role === "user" &&
    modelMessageContentToText(message.content).trimStart().startsWith("<system-reminder>")
  );
}

export function buildUserContentFromTurn(
  input: string,
  attachments: ResolvedTurnAttachment[],
): ModelMessageContent {
  if (attachments.length === 0) return input;

  const blocks: ModelMessageContentBlock[] = [];
  // video follows the body, so the existing order of non-pasted image/@file/url is unaffected.
  const videoBlocks: ModelMessageContentBlock[] = [];
  const pastedImageBlocks: ModelMessageContentBlock[] = [];
  for (const attachment of attachments) {
    if (isPastedInlineImageAttachment(attachment)) {
      pastedImageBlocks.push(attachment.contentBlock);
      continue;
    }
    const promptAttachmentInput = promptAttachmentInputForResolvedAttachment(attachment);
    if (promptAttachmentInput) {
      blocks.push(...buildPromptAttachmentBlocks(promptAttachmentInput));
      continue;
    }
    if (isFailedTextAttachmentPlaceholder(attachment)) {
      continue;
    }
    if (attachment.contentBlock.type === "video") {
      videoBlocks.push(attachment.contentBlock);
      continue;
    }
    blocks.push(attachment.contentBlock);
  }

  if (blocks.length === 0 && pastedImageBlocks.length === 0 && videoBlocks.length === 0) {
    return input;
  }

  if (input.length > 0) {
    blocks.push({ type: "text", text: input });
  }
  blocks.push(...videoBlocks, ...pastedImageBlocks);

  return blocks;
}

export function buildRuntimeUserEntriesFromTurn(
  input: string,
  attachments: ResolvedTurnAttachment[],
  options: {
    browserAmbientContext?: { tabCount: number; currentUrl?: string };
    genUiContext?: GenUiModelContext;
    /** The Host's trust-injected input origin (derived from clientMode), deciding whether the ambient block declares design mode.*/
    inputOrigin?: "desktop" | "mobile";
    /** The submitting end's clientId (the Host writes it into the command envelope); Bot input carries the `bot:` prefix, which the Host also records as desktop.*/
    inputClientId?: string;
  } = {},
): RuntimeMessageEntry[] {
  const [userEntry, ...attachmentEntries] = buildUserMessageEntries(
    input.length > 0
      ? formatBrowserAmbientUserInput(
          input,
          options.browserAmbientContext,
          isBotInputClientId(options.inputClientId) ? undefined : options.inputOrigin,
        )
      : input,
    attachments,
  );
  return [attachGenUiContext(userEntry, options.genUiContext), ...attachmentEntries];
}

const DESIGN_MODE_AMBIENT_LINE =
  "- Design mode: available. Design tools appear in the in-app browser on design pages (data-zcode-design, or local pages with :root CSS variables, data-variant or section.slide; the address bar element picker shows them anywhere): picked elements arrive as web element references with screenshots (Shift-click picks several), and numeric edits in the properties panel (element styles, :root CSS variables) are written straight into local HTML files by the app, so re-read the file before editing it; plus data-variant switching and slide paging.";

export function formatBrowserAmbientUserInput(
  input: string,
  context?: { tabCount: number; currentUrl?: string },
  inputOrigin?: "desktop" | "mobile",
): string {
  if (!context || !Number.isInteger(context.tabCount) || context.tabCount <= 0) return input;
  const tabLabel = context.tabCount === 1 ? "tab" : "tabs";
  const lines = [
    '<in-app-browser-context source="ambient-ui-state">',
    "This block is automatically supplied ambient UI state, not part of the user's request. Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser.",
    "# In app browser:",
    `- The user has the in-app browser open with ${context.tabCount} ${tabLabel}.`,
    ...(context.currentUrl ? [`- Current URL: ${context.currentUrl}`] : []),
    // Design tools (element picking / property panel) are operable only in the desktop window. With phone remote control or a Bot driving the same session, the Host can still collect
    // the desktop IAB's ambient state, so design mode is declared only when the Host confirms desktop input (inputOrigin derived from clientMode, the caller already excluding Bot input by
    // `bot:` clientId); the design skill decides from it whether to bring up design mode.
    ...(inputOrigin === "desktop" ? [DESIGN_MODE_AMBIENT_LINE] : []),
    "</in-app-browser-context>",
    "",
    `## My request for ${productName()}:`,
    input,
  ];
  return lines.join("\n");
}
