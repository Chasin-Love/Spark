import { parseRuntimeInputPresentation } from "@spark/contracts";
import {
  INTERRUPT_MARKER_SOURCE,
  isKnownSystemReminderSource,
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import {
  formatIncomingMessage,
  inputPresentationRole,
  isMidTurnInputPresentation,
  type InputPresentationRole,
} from "../../system-reminder/incoming-message.js";
import {
  getSystemReminderDescriptor,
  wrapSystemReminderForSource,
} from "../../system-reminder/source.js";

const INCOMING_MESSAGE_SOURCE = "incoming_message";
// The separator between two adjacent notification blocks in an idle batch.
const TASK_NOTIFICATION_BLOCK_SEPARATOR = "\n";

/** A projection mapping owned by a single request; never written into canonical history or the provider payload.*/
export class ProviderEntryOrigins {
  private readonly origins = new WeakMap<RuntimeMessageEntry, readonly RuntimeMessageEntry[]>();

  get(entry: RuntimeMessageEntry): readonly RuntimeMessageEntry[] {
    return this.origins.get(entry) ?? [entry];
  }

  set(entry: RuntimeMessageEntry, inputs: readonly RuntimeMessageEntry[]): void {
    this.origins.set(
      entry,
      inputs.flatMap((input) => this.get(input)),
    );
  }

  /**
   * The projected-entry position of the last real user input in the original order; -1 when there is none.
   * Fix reason: under MCS a guide folds into the system at the run's tail and can land after a later real prompt; taking the last entry
   * with a real-user source by projected position would pick that system, and the prompt's images would lose media-budget protection.
   */
  latestRealUserIndex(
    projected: readonly RuntimeMessageEntry[],
    canonical: readonly RuntimeMessageEntry[],
  ): number {
    const latest = canonical.findLast(isCanonicalRealUser);
    return latest ? projected.findIndex((entry) => this.get(entry).includes(latest)) : -1;
  }

  representative(entry: RuntimeMessageEntry): RuntimeMessageEntry | undefined {
    const entries = this.get(entry);
    return (
      entries.findLast(isCanonicalRealUser) ??
      entries.findLast((item) => !isRuntimeAttachmentEntry(item))
    );
  }
}

function isCanonicalRealUser(entry: RuntimeMessageEntry): boolean {
  return (
    !isRuntimeAttachmentEntry(entry) &&
    entry.message.role === "user" &&
    !entry.message.toolCallId &&
    !entry.message.toolName &&
    (!entry.metadata || entry.metadata.source === "real_user")
  );
}

export function isPresentedInput(entry: RuntimeMessageEntry): boolean {
  return parseRuntimeInputPresentation(entry.metadata?.inputPresentation) !== undefined;
}

export function inputRoleOf(entry: RuntimeMessageEntry): InputPresentationRole | undefined {
  const presentation = parseRuntimeInputPresentation(entry.metadata?.inputPresentation);
  return presentation && inputPresentationRole(presentation);
}

/**
 * Input that is still a user message after projection (real prompt, child task, new-turn notification).
 * Only the projected entry itself counts: mid-turn messages projected as attachments and MCS degradation blocks do not.
 * The source mapping is not consulted: a user_steer's source is real_user, but projected as an attachment it is not a prompt.
 */
export function isUserInputMessage(entry: RuntimeMessageEntry): boolean {
  if (isRuntimeAttachmentEntry(entry) || entry.message.role !== "user") return false;
  // A mid-turn message with media can only keep the user-message shape; the merge rules stay the same as an attachment's.
  if (entry.metadata?.source === INCOMING_MESSAGE_SOURCE) return false;
  // A compact summary is an ordinary user message, and the preceding user text likewise ends with a newline.
  // Judged by compactBoundary, not by source: summaries and old background notifications both use legacy_synthetic.
  if (entry.metadata?.compactBoundary) return true;
  if (entry.metadata?.source === INTERRUPT_MARKER_SOURCE) return true;
  return isCanonicalRealUser(entry) || isPresentedInput(entry);
}

export function isMidTurnInput(entry: RuntimeMessageEntry): boolean {
  return inputRoleOf(entry) === "mid_turn";
}

/** The user's real-input prompt: excludes mid-turn messages, child tasks, new-turn notifications, goal continuations, interruption markers and compact summaries.*/
export function isRealUserPrompt(entry: RuntimeMessageEntry): boolean {
  return isCanonicalRealUser(entry) && !isPresentedInput(entry);
}

/**
 * Input that opens a user turn: input that lives in history as an ordinary user message (real prompt, child task, new-turn notification,
 * interruption marker, compact summary). Mid-turn messages are attachments and do not count.
 * Both the reminder cadence count and the mid-turn messages' bubble boundary divide by it.
 */
export function isUserTurnInput(entry: RuntimeMessageEntry): boolean {
  return isUserInputMessage(entry) && !isMidTurnInput(entry);
}

export function projectIncomingMessageEntries(
  entries: readonly RuntimeMessageEntry[],
  origins: ProviderEntryOrigins,
): RuntimeMessageEntry[] {
  return entries.map((entry, index) => {
    if (isRuntimeAttachmentEntry(entry) || entry.message.role !== "user") return entry;
    const presentation = parseRuntimeInputPresentation(entry.metadata?.inputPresentation);
    if (!presentation) return entry;
    const content = entry.message.content;
    const media =
      typeof content === "string" ? [] : content.filter((block) => block.type !== "text");
    const textBlocks =
      typeof content === "string"
        ? [content]
        : content.flatMap((block) => (block.type === "text" ? [block.text] : []));
    // A new-turn notification does not go through Attachment wrapping; labels and escaping are completed at the same projection boundary, keeping the user identity and the original history.
    // Fix reason: an idle batch used to split the joined string back into items here by the <task-notification> prefix, and an in-run workflow
    // notification does not start with it, so it was merged into the previous item's wrapper. Now each notification of a batch is stored as one text block and wrapped block by block here,
    // with one "\n" at the end of every block but the last: identical to the content block after adjacent per-item user messages merge, consistent live and on cold recovery.
    if (presentation === "task_notification" && media.length === 0 && textBlocks.length > 1) {
      const projected: RuntimeMessageEntry = {
        ...entry,
        message: {
          ...entry.message,
          content: textBlocks.map((notification, blockIndex) => ({
            type: "text",
            text: `${wrapSystemReminderForSource(
              INCOMING_MESSAGE_SOURCE,
              formatIncomingMessage(notification, presentation),
            )}${blockIndex < textBlocks.length - 1 ? TASK_NOTIFICATION_BLOCK_SEPARATOR : ""}`,
          })),
        },
      };
      origins.set(projected, [entry]);
      return projected;
    }
    const body = textBlocks.join("\n");
    // A single notification and an old-version batch stored as one joined string are each wrapped once, same as the published version.
    const text =
      presentation === "task_notification"
        ? wrapSystemReminderForSource(
            INCOMING_MESSAGE_SOURCE,
            formatIncomingMessage(body, presentation),
          )
        : formatIncomingMessage(body, presentation, {
            inHumanTurn:
              presentation === "task_notification_steer" && isInHumanTurn(entries, index),
          });
    // Mid-turn messages (including human guides) all go through attachment, folding into the run's system under MCS.
    // Fix reason: a human guide was once projected as standalone user text under MCS and moved to the run's tail, differing from other mid-turn messages,
    // from MCS-off and from the published version; a guide is an in-turn hint and projects by the same rule.
    const asAttachment = isMidTurnInputPresentation(presentation);
    // A mid-turn message with an image likewise needs the prefix and explanation, or the model would take it for a new user turn.
    // Text blocks are newline-joined and wrapped once, placed at the first block; media follows in original order.
    // An attachment can only be a string, so the user-message shape is kept here and the wrapping is completed at this spot.
    const projected: RuntimeMessageEntry =
      media.length > 0
        ? {
            message: {
              ...entry.message,
              content: [
                {
                  type: "text",
                  text: asAttachment
                    ? wrapSystemReminderForSource(INCOMING_MESSAGE_SOURCE, text)
                    : text,
                },
                ...media,
              ],
            },
            metadata: asAttachment
              ? { source: INCOMING_MESSAGE_SOURCE, inputPresentation: presentation }
              : entry.metadata,
          }
        : asAttachment
          ? {
              kind: "attachment",
              content: text,
              metadata: { source: INCOMING_MESSAGE_SOURCE, inputPresentation: presentation },
            }
          : { ...entry, message: { ...entry.message, content: text } };
    origins.set(projected, [entry]);
    return projected;
  });
}

// Search backward from the notification, skipping attachments, system, reminders and other mid-turn messages; hitting a real prompt first means the same turn.
// Hitting an assistant, tool result or another user message (new-turn notification, child task, compact summary etc.) means not.
function isInHumanTurn(entries: readonly RuntimeMessageEntry[], index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor--) {
    const entry = entries[cursor]!;
    if (isRuntimeAttachmentEntry(entry) || entry.message.role === "system") continue;
    if (entry.message.role !== "user" || entry.message.toolCallId || entry.message.toolName) {
      return false;
    }
    if (isMidTurnInput(entry) || isReminderMessage(entry)) continue;
    return isCanonicalRealUser(entry) && !isPresentedInput(entry);
  }
  return false;
}

export function isReminderMessage(entry: RuntimeMessageEntry): boolean {
  const source = entry.metadata?.source;
  if (!isKnownSystemReminderSource(source)) return false;
  const descriptor = getSystemReminderDescriptor(source);
  return descriptor.isMeta && descriptor.channel !== "real_user";
}
