import {
  ProviderEntryOrigins,
  isMidTurnInput,
  isPresentedInput,
  isReminderMessage,
  isUserInputMessage,
  isUserTurnInput,
  projectIncomingMessageEntries,
} from "./provider-entry-origins.js";
import {
  projectMidConversationSystemEntries,
  moveLegacySystemRemindersAfterToolResultRun,
  isToolResultUserMessage,
  type ProjectedRuntimeMessageEntry,
} from "./provider-mid-conversation-system.js";
import type { ModelMessageContent, ModelMessageContentBlock } from "@spark/contracts";
import type { ModelInputMessage, RuntimeMessageEntry } from "../../agent/message-history.js";
import {
  OUTPUT_TOKEN_CONTINUATION_SOURCE,
  cloneModelInputMessage,
  toModelToolCall,
  cloneModelMessageContent,
  isKnownSystemReminderSource,
  isRuntimeAttachmentEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import { isToolSearchAnnouncementMetadata } from "../../tool/search/history.js";
import {
  getSystemReminderDescriptor,
  isMidConversationSystemSource,
  wrapSystemReminderForSource,
  type SystemReminderSource,
} from "../../system-reminder/source.js";

export interface ProviderRequestMessageProjectionResult {
  messages: ModelInputMessage[];
  /** For internal attribution only; runtime metadata does not enter `messages`.*/
  sourceEntries: Array<RuntimeMessageEntry | undefined>;
  /**
   * For context-composition statistics only: same index as `messages`, listing every source entry (attachments included) that composed that message.
   * `sourceEntries` gives only one representative entry, and a pure-attachment message has none; an MCS merge or a reminder folded into a tool result
   * can only be attributed from here. Derived messages (Tool loaded.) get an empty array.
   */
  originEntries: Array<readonly RuntimeMessageEntry[]>;
  diagnostics: {
    bubbledAttachmentEntryCount: number;
    latestRealUserMessageIndex?: number;
    strippedRuntimeMetaCount: number;
    cacheControlIndex?: number;
  };
}

// Merging adjacent user messages is the Anthropic provider's protocol-serialization responsibility;
// the MCS/provider projection stays provider-neutral, so OpenAI-compatible request shapes are unaffected.
const ENABLE_MCS_ADJACENT_USER_MERGE = false;
const TOOL_SEARCH_LOADED_MESSAGE = "Tool loaded.";
// Placeholder text the adapter adds to an empty reply; the model may also echo this text from history, so it is treated as blank.
const EMPTY_ASSISTANT_CONTENT_PLACEHOLDER = "(no content)";

// State changes must keep their causal position relative to older target continuations.
const NON_BUBBLING_ATTACHMENT_SOURCES: ReadonlySet<SystemReminderSource> = new Set([
  "goal_state_change",
]);

export function buildProviderRequestMessages(input: {
  entries: readonly RuntimeMessageEntry[];
  applyCacheControl?: boolean;
  skipCacheWrite?: boolean;
  useMidConversationSystem?: boolean;
  /** Decided by the model request's capability; when not passed, no folding and no newline padding (OpenAI-compatible protocol, estimation and microcompact).*/
  foldRemindersIntoToolResults?: boolean;
  /** Decided by the model request's capability; when not passed, replies with no visible content are kept (OpenAI-compatible protocol, estimation and microcompact).*/
  dropReasoningOnlyOrBlankAssistants?: boolean;
  loadedToolCallIds?: ReadonlySet<string>;
}): ProviderRequestMessageProjectionResult {
  const useMidConversationSystem = input.useMidConversationSystem !== false;
  const origins = new ProviderEntryOrigins();
  // Deletion is the projection's first step: bubbling, MCS placement, reminder folding and newline padding all treat this reply as nonexistent.
  const presentEntries =
    input.dropReasoningOnlyOrBlankAssistants === true
      ? input.entries.filter((entry) => !isReasoningOnlyOrBlankAssistant(entry))
      : input.entries;
  const reorderResult = reorderAttachmentLikeEntries(
    projectIncomingMessageEntries(
      presentEntries.filter(
        (entry) =>
          !(
            entry.kind === "attachment" &&
            isToolSearchAnnouncementMetadata(entry.metadata) &&
            !entry.content
          ),
      ),
      origins,
    ),
  );
  const midSystemProjection = useMidConversationSystem
    ? projectMidConversationSystemEntries(reorderResult.entries, origins)
    : { entries: reorderResult.entries };
  const projectedEntries = deriveGenUiStates(
    moveLegacySystemRemindersAfterToolResultRun(midSystemProjection.entries),
    origins,
  );
  // media-budget runs on provider-clean messages, so the post-projection index of the
  // latest real user must be recorded before metadata is stripped, or a user-literal system-reminder would be misread as meta.
  const latestRealUserMessageIndex = origins.latestRealUserIndex(projectedEntries, input.entries);
  const renderedMessages = projectedEntries.map(renderProjectedEntryToModelMessage);
  // Tool loaded. is inserted before folding and newline padding: the reminder right after a search batch goes after it, not folded into the tool result;
  // newlines are padded as usual before later user input.
  const appended = appendToolSearchSuccessMessages(renderedMessages, input.loadedToolCallIds);
  const appendedEntries = representativeEntries(appended.indexMap, projectedEntries);
  // Folding into a tool result and newline padding come from the same protocol fact: adjacent user content merges into one message.
  const mergesAdjacentUserContent = input.foldRemindersIntoToolResults === true;
  const folded = mergesAdjacentUserContent
    ? foldRemindersIntoToolResults(appended.messages, appendedEntries)
    : identityMergeResult(appended.messages);
  // The newline decision comes after the fold, and nothing is padded when the previous block is a tool_result: padding first would leave a "\n" inside
  // the array-shaped tool result.
  // Fix reason: the padded newline simulates the separator when adjacent user content merges. The OpenAI-compatible protocol does not merge user messages,
  // so padding would only rewrite the previous request's last block and miss the prefix cache; it is padded only on protocols that merge.
  const foldResult = composeIndexMap(appended.indexMap, {
    messages: mergesAdjacentUserContent
      ? separateUserTextBeforeUserInput(
          folded.messages,
          representativeEntries(folded.indexMap, appendedEntries),
        )
      : folded.messages,
    indexMap: folded.indexMap,
  });
  const mergeResult = ENABLE_MCS_ADJACENT_USER_MERGE
    ? composeIndexMap(foldResult.indexMap, mergeAdjacentUserMessages(foldResult.messages))
    : foldResult;
  const messages = mergeResult.messages;
  const sourceEntries: Array<RuntimeMessageEntry | undefined> = Array.from({
    length: messages.length,
  });
  const originEntries: RuntimeMessageEntry[][] = Array.from({ length: messages.length }, () => []);
  for (const [projectedIndex, mergedIndex] of mergeResult.indexMap.entries()) {
    const entry = projectedEntries[projectedIndex];
    if (entry) originEntries[mergedIndex]!.push(...origins.get(entry));
    if (sourceEntries[mergedIndex] !== undefined) continue;
    if (entry) sourceEntries[mergedIndex] = origins.representative(entry);
  }
  const mappedLatestRealUserMessageIndex =
    latestRealUserMessageIndex >= 0 ? (mergeResult.indexMap[latestRealUserMessageIndex] ?? -1) : -1;
  // A plain-text steer folded into a tool result is no longer a standalone user message; pointing at the tool message would make the media budget
  // protect the tool's images as current user attachments. A steer itself has no media; taking -1 keeps the same protection scope as before the fold.
  const finalLatestRealUserMessageIndex =
    messages[mappedLatestRealUserMessageIndex]?.role === "tool"
      ? -1
      : mappedLatestRealUserMessageIndex;
  const cacheControlIndex =
    input.applyCacheControl === true
      ? finalizeLatestNonSystemMessageCacheControl(messages, {
          skipCacheWrite: input.skipCacheWrite === true,
        })
      : undefined;

  return {
    messages,
    sourceEntries,
    originEntries,
    diagnostics: {
      bubbledAttachmentEntryCount: reorderResult.bubbledAttachmentEntryCount,
      // The new marker proves 'no real user'; omitting the index would make the media budget re-guess the source by user role.
      ...(finalLatestRealUserMessageIndex >= 0 ||
      input.entries.some(isPresentedInput) ||
      input.loadedToolCallIds?.size
        ? { latestRealUserMessageIndex: finalLatestRealUserMessageIndex }
        : {}),
      strippedRuntimeMetaCount: input.entries.filter((entry) => entry.metadata).length,
      ...(cacheControlIndex !== undefined ? { cacheControlIndex } : {}),
    },
  };
}

// Page state hangs on its owning input and is derived beside the input only after all sorting ends; it takes no part in bubbling or MCS merge.
// Fix reason: the state used to be a standalone attachment right after the input, so when mid-turn messages bubbled, the state stayed put and was separated from its owning guide.
// When the input folds into the MCS system, the state stays on the user side ahead of that system ([state][system]); otherwise [input][state].
function deriveGenUiStates(
  entries: readonly ProjectedRuntimeMessageEntry[],
  origins: ProviderEntryOrigins,
): ProjectedRuntimeMessageEntry[] {
  return entries.flatMap((entry) => {
    const states = origins.get(entry).flatMap((origin) => {
      const body = origin.metadata?.genUiState;
      return body ? [systemReminderAttachmentEntry("gen_ui_state", body)] : [];
    });
    if (states.length === 0) return [entry];
    return !isRuntimeAttachmentEntry(entry) && entry.message.role === "system"
      ? [...states, entry]
      : [entry, ...states];
  });
}

// Derived messages (Tool loaded.) have no corresponding entry; their slot is undefined.
function representativeEntries(
  indexMap: readonly number[],
  entries: readonly (ProjectedRuntimeMessageEntry | undefined)[],
): Array<ProjectedRuntimeMessageEntry | undefined> {
  const result: Array<ProjectedRuntimeMessageEntry | undefined> = [];
  for (const [index, mergedIndex] of indexMap.entries()) result[mergedIndex] ??= entries[index];
  return result;
}

function identityMergeResult(messages: ModelInputMessage[]): MessageMergeResult {
  return { messages, indexMap: messages.map((_, index) => index) };
}

// A reply with no tool calls and no visible content (every block is thinking or blank text): interrupted mid-thinking (send now, stop),
// stream failed after thinking, or only thinking and whitespace came back.
// Fix reason: deletion used to happen in the adapter's request normalization, later than the MCS placement here. An MCS system placed before this reply on the
// 'an assistant follows' rule would, once the reply was deleted, make the request a system directly followed by user, the provider would return 400, and every later request in the session would fail.
// Now deletion happens only here, as the projection's first step. Strings and empty arrays are not deleted: a reply with no output at all is stored as an empty string, carries usage,
// and stays as an estimation anchor; an empty array's every is vacuously true, so it is excluded separately (see docs/design/v2/model/assistant-block-order.md 'Replies with no visible content').
function isReasoningOnlyOrBlankAssistant(entry: RuntimeMessageEntry): boolean {
  if (isRuntimeAttachmentEntry(entry)) return false;
  const { role, content, toolCalls } = entry.message;
  if (role !== "assistant" || (toolCalls?.length ?? 0) > 0) return false;
  if (typeof content === "string" || content.length === 0) return false;
  return content.every(
    (block) =>
      block.type === "reasoning" ||
      (block.type === "text" &&
        (block.text.trim().length === 0 ||
          block.text.trim() === EMPTY_ASSISTANT_CONTENT_PLACEHOLDER)),
  );
}

interface AttachmentReorderResult {
  entries: RuntimeMessageEntry[];
  bubbledAttachmentEntryCount: number;
}

function reorderAttachmentLikeEntries(
  entries: readonly RuntimeMessageEntry[],
): AttachmentReorderResult {
  const result: RuntimeMessageEntry[] = [];
  const pending: RuntimeMessageEntry[] = [];
  let bubbledAttachmentEntryCount = 0;

  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (isAttachmentLikeUserEntry(entry)) {
      pending.push(entry);
      continue;
    }

    // Stop points are assistant / system / tool result; ordinary user input is not a stop point (mid-turn messages excepted, see below).
    if (!isRuntimeAttachmentEntry(entry) && isBubbleStop(entry.message) && pending.length > 0) {
      result.push(...pending);
      bubbledAttachmentEntryCount += pending.length;
      pending.length = 0;
    }
    // A mid-turn message does not cross ordinary user input: it and the attachments generated after the input stay behind it, while earlier ones keep bubbling.
    // Fix reason: when a preempted turn had no output at all, send-now opened a new round and the user_steer bubbled ahead of the preempted prompt,
    // so the last thing the model read was the already-superseded old instruction. pending is in reverse order: the last mid-turn message was generated earliest.
    if (isUserTurnInput(entry)) {
      const staying = pending.splice(0, pending.findLastIndex(isMidTurnInput) + 1);
      result.push(...staying);
      bubbledAttachmentEntryCount += staying.length;
    }
    result.push(entry);
  }

  if (pending.length > 0) {
    result.push(...pending);
    bubbledAttachmentEntryCount += pending.length;
  }

  result.reverse();
  return { entries: result, bubbledAttachmentEntryCount };
}

function isAttachmentLikeUserEntry(entry: RuntimeMessageEntry): boolean {
  // Mid-turn messages are treated as attachments, bubbling with the others in generation order;
  // the input is not a stop point, and later announcements do not cross it either.
  if (isMidTurnInput(entry)) return true;
  if (isPresentedInput(entry)) return false;
  if (isRuntimeAttachmentEntry(entry)) {
    const source = entry.metadata.source;
    if (!isKnownSystemReminderSource(source)) return false;
    if (NON_BUBBLING_ATTACHMENT_SOURCES.has(source)) return false;
    const descriptor = getSystemReminderDescriptor(source);
    if (descriptor.channel === "history_continuity") return false;
    return (
      descriptor.isMeta &&
      descriptor.providerVisibility === "provider_visible" &&
      descriptor.channel !== "tool_result" &&
      descriptor.channel !== "real_user"
    );
  }

  if (entry.message.role !== "user") return false;
  if (isToolResultUserMessage(entry.message)) return false;
  const source = entry.metadata?.source;
  if (!source || source === "real_user") return false;
  if (source === "legacy_synthetic") return true;
  if (!isKnownSystemReminderSource(source)) return false;
  if (isMidConversationSystemSource(source)) return false;

  const descriptor = getSystemReminderDescriptor(source);
  if (descriptor.channel === "history_continuity") return false;
  return (
    descriptor.isMeta &&
    descriptor.providerVisibility === "provider_visible" &&
    descriptor.channel !== "tool_result" &&
    descriptor.channel !== "real_user"
  );
}

function isBubbleStop(message: ModelInputMessage): boolean {
  return (
    message.role === "system" ||
    message.role === "assistant" ||
    message.role === "tool" ||
    isToolResultUserMessage(message)
  );
}

function renderProjectedEntryToModelMessage(
  entry: ProjectedRuntimeMessageEntry,
): ModelInputMessage {
  if (isRuntimeAttachmentEntry(entry)) {
    const source = entry.metadata.source;
    if (!isKnownSystemReminderSource(source)) {
      throw new Error(`Attachment source ${source} is not a system reminder source`);
    }
    const message: ModelInputMessage = {
      role: "user",
      // An incoming payload can also contain a closing tag; it is escaped uniformly at provider wrapping, and the canonical original is unchanged.
      content: wrapSystemReminderForSource(source, entry.content),
    };
    if (entry.cacheControl) {
      message.cacheControl = { ...entry.cacheControl };
    }
    return message;
  }
  const message = cloneModelInputMessage(entry.message);
  // Internal history uses the target identity; only the existing provider render restores the real model wrapper.
  for (let index = 0; index < (message.toolCalls?.length ?? 0); index++) {
    message.toolCalls![index] = toModelToolCall(message.toolCalls![index]!);
  }
  if (message.modelCallWrapper) {
    message.toolName = message.modelCallWrapper;
    delete message.modelCallWrapper;
  }
  return message;
}

// Adjacent user message merge rule: user input messages, file bodies backfilled by compaction, and the user text right before a Continue hint end with a newline;
// nothing is padded when an attachment folds into the previous message. Newlines are padded by position, regardless of the previous block's source; a tool result is not text and gets none.
// No padding when the text already ends with a newline, keeping the projection idempotent over its own output.
function separateUserTextBeforeUserInput(
  messages: ModelInputMessage[],
  entries: readonly (ProjectedRuntimeMessageEntry | undefined)[],
): ModelInputMessage[] {
  for (let index = 1; index < messages.length; index++) {
    const previous = messages[index - 1]!;
    const entry = entries[index];
    if (!entry || !startsWithText(messages[index]!.content)) continue;
    if (
      !isUserInputMessage(entry) &&
      !isOutputTokenContinuation(entry) &&
      !isCompactFileRestoreEntry(entry)
    ) {
      continue;
    }
    if (previous.role !== "user" || isToolResultUserMessage(previous)) continue;
    messages[index - 1] = { ...previous, content: appendNewlineToLastText(previous.content) };
  }
  return messages;
}

// A Continue hint appended after the output cap does not count as user input, yet it can also directly follow user text: the previous reply had only thinking,
// was deleted; a zero-output truncation left no assistant; reminders bubbled ahead of it.
// Fix reason: after deletion moved to the projection's first step, this once got no padded newline, so the two texts ran together when merged into one message
// ('the original text glued straight into Output token limit hit...'); when deletion lived in the adapter, merging user messages did pad the newline.
// Once persisted, Continue is recognized by metadata.source - the same verdict live and on cold recovery.
function isOutputTokenContinuation(entry: ProjectedRuntimeMessageEntry): boolean {
  return (
    !isRuntimeAttachmentEntry(entry) && entry.metadata?.source === OUTPUT_TOKEN_CONTINUATION_SOURCE
  );
}

function startsWithText(content: ModelMessageContent): boolean {
  return typeof content === "string" || content[0]?.type === "text";
}

function appendNewlineToLastText(content: ModelMessageContent): ModelMessageContent {
  if (typeof content === "string") return content.endsWith("\n") ? content : `${content}\n`;
  const last = content.at(-1);
  if (last?.type !== "text" || last.text.endsWith("\n")) return content;
  return [...content.slice(0, -1), { ...last, text: `${last.text}\n` }];
}

interface MessageMergeResult {
  messages: ModelInputMessage[];
  indexMap: number[];
}

function composeIndexMap(first: readonly number[], second: MessageMergeResult): MessageMergeResult {
  return { messages: second.messages, indexMap: first.map((index) => second.indexMap[index]!) };
}

// A user-side reminder right after tool results folds into the content of this group's last tool result.
// MCS only decides which reminders stay on the user side; it does not change this rule. Stop at the first message that does not fold.
function foldRemindersIntoToolResults(
  messages: readonly ModelInputMessage[],
  entries: readonly (ProjectedRuntimeMessageEntry | undefined)[],
): MessageMergeResult {
  const result: ModelInputMessage[] = [];
  const indexMap: number[] = [];
  for (const [index, message] of messages.entries()) {
    const previous = result.at(-1);
    const entry = entries[index];
    const content =
      previous?.role === "tool" && entry && isFoldableReminder(entry, message)
        ? foldIntoToolResultContent(previous.content, message.content)
        : undefined;
    if (previous && content) {
      const cacheControl = message.cacheControl ?? previous.cacheControl;
      result[result.length - 1] = {
        ...previous,
        content,
        ...(cacheControl ? { cacheControl: { ...cacheControl } } : {}),
      };
      indexMap.push(result.length - 1);
      continue;
    }
    indexMap.push(result.length);
    result.push(message);
  }
  return { messages: result, indexMap };
}

// Mid-turn messages are treated as attachments and fold the same way; mid-turn messages with media do not fold.
// MCS degradation blocks do not fold; legacy_synthetic also carries old background notifications and compact summaries, and likewise does not fold.
// File bodies backfilled by compaction merge as ordinary user messages; they do not fold into the tool result at the preserved segment's tail.
function isFoldableReminder(
  entry: ProjectedRuntimeMessageEntry,
  message: ModelInputMessage,
): boolean {
  if (message.role !== "user" || isToolResultUserMessage(message)) return false;
  if (typeof message.content !== "string" && message.content.some((b) => b.type !== "text")) {
    return false;
  }
  if (isCompactFileRestoreEntry(entry)) return false;
  if (isRuntimeAttachmentEntry(entry)) return true;
  if (isPresentedInput(entry)) return false;
  return isReminderMessage(entry);
}

// Fix reason: a backfilled body once projected as an ordinary attachment, so when the auto/reactive preserved segment ended in a tool result it folded into that tool result,
// and no newline separated the two bodies; a read-file backfill should be standalone user text after the tool result, merged the same way as an ordinary user message.
function isCompactFileRestoreEntry(entry: ProjectedRuntimeMessageEntry): boolean {
  return (
    isRuntimeAttachmentEntry(entry) && entry.metadata.source === "resume_referenced_session_context"
  );
}

function foldIntoToolResultContent(
  toolContent: ModelMessageContent,
  reminder: ModelMessageContent,
): ModelMessageContent | undefined {
  const reminderBlocks = modelContentToMergeBlocks(reminder);
  if (typeof toolContent === "string") {
    return [
      toolContent,
      ...reminderBlocks.map((block) => (block.type === "text" ? block.text : "")),
    ]
      .map((text) => text.trim())
      .filter(Boolean)
      .join("\n\n");
  }
  if (toolContent.some((block) => block.type === "tool_reference")) return undefined;
  return [...appendNewlineToLastTextBlock(toolContent), ...reminderBlocks];
}

function appendNewlineToLastTextBlock(
  content: ModelMessageContentBlock[],
): ModelMessageContentBlock[] {
  const last = content.at(-1);
  if (last?.type !== "text") return content;
  return [...content.slice(0, -1), { ...last, text: `${last.text}\n` }];
}

function mergeAdjacentUserMessages(messages: readonly ModelInputMessage[]): MessageMergeResult {
  const merged: ModelInputMessage[] = [];
  const indexMap: number[] = [];

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    const previous = merged.at(-1);
    if (previous && canMergeAdjacentUserMessages(previous, message)) {
      const mergedIndex = merged.length - 1;
      merged[mergedIndex] = mergeUserMessages(previous, message);
      indexMap[index] = mergedIndex;
      continue;
    }

    indexMap[index] = merged.length;
    merged.push(message);
  }

  return { messages: merged, indexMap };
}

function appendToolSearchSuccessMessages(
  messages: readonly ModelInputMessage[],
  loadedToolCallIds?: ReadonlySet<string>,
): MessageMergeResult {
  if (!loadedToolCallIds?.size)
    return { messages: [...messages], indexMap: messages.map((_, index) => index) };
  const result: ModelInputMessage[] = [];
  const indexMap: number[] = [];
  let pendingLoaded = 0;
  for (const [index, message] of messages.entries()) {
    indexMap.push(result.length);
    result.push(message);
    if (message.role === "tool" && message.toolCallId && loadedToolCallIds.has(message.toolCallId))
      pendingLoaded++;
    // Success hints are derived only in the final projection; a whole batch of tool results must stay continuous and cannot be split by a hint.
    if (messages[index + 1]?.role !== "tool") {
      while (pendingLoaded > 0) {
        result.push({ role: "user", content: TOOL_SEARCH_LOADED_MESSAGE });
        pendingLoaded--;
      }
    }
  }
  return { messages: result, indexMap };
}

function canMergeAdjacentUserMessages(
  previous: ModelInputMessage,
  next: ModelInputMessage,
): boolean {
  if (previous.role !== "user" || next.role !== "user") return false;
  return !isToolResultUserMessage(previous) && !isToolResultUserMessage(next);
}

function mergeUserMessages(
  previous: ModelInputMessage,
  next: ModelInputMessage,
): ModelInputMessage {
  const merged: ModelInputMessage = {
    role: "user",
    content: mergeUserContent(previous.content, next.content),
  };
  const cacheControl = next.cacheControl ?? previous.cacheControl;
  if (cacheControl) merged.cacheControl = { ...cacheControl };
  return merged;
}

function mergeUserContent(
  previous: ModelMessageContent,
  next: ModelMessageContent,
): ModelMessageContentBlock[] {
  const previousBlocks = modelContentToMergeBlocks(previous);
  const nextBlocks = modelContentToMergeBlocks(next);
  const previousLast = previousBlocks.at(-1);
  const nextFirst = nextBlocks[0];

  if (previousLast?.type === "text" && nextFirst?.type === "text") {
    previousBlocks[previousBlocks.length - 1] = {
      ...previousLast,
      text: `${previousLast.text}\n`,
    };
  }

  return [...previousBlocks, ...nextBlocks];
}

function modelContentToMergeBlocks(content: ModelMessageContent): ModelMessageContentBlock[] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return cloneModelMessageContent(content) as ModelMessageContentBlock[];
}

function finalizeLatestNonSystemMessageCacheControl(
  messages: ModelInputMessage[],
  options: { skipCacheWrite?: boolean } = {},
): number | undefined {
  clearNonSystemMessageCacheControl(messages);

  const latestIndex = findPreviousNonSystemMessageIndex(messages, messages.length - 1);
  if (latestIndex === undefined) return undefined;

  // But not as a cache write breakpoint: the marker should move forward to the real context before the compact prompt.
  const cacheControlIndex =
    options.skipCacheWrite === true
      ? findPreviousNonSystemMessageIndex(messages, latestIndex - 1)
      : latestIndex;
  if (cacheControlIndex === undefined) return undefined;

  const message = messages[cacheControlIndex]!;
  messages[cacheControlIndex] = {
    ...message,
    cacheControl: { type: "ephemeral" },
  };
  return cacheControlIndex;
}

function findPreviousNonSystemMessageIndex(
  messages: readonly ModelInputMessage[],
  startIndex: number,
): number | undefined {
  for (let index = Math.min(startIndex, messages.length - 1); index >= 0; index--) {
    if (messages[index]?.role !== "system") return index;
  }
  return undefined;
}

function clearNonSystemMessageCacheControl(messages: ModelInputMessage[]): void {
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    if (message.role === "system" || !message.cacheControl) continue;
    const { cacheControl: _cacheControl, ...messageWithoutCacheControl } = message;
    messages[index] = messageWithoutCacheControl;
  }
}
