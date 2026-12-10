export type ConversationMessageProjectionPolicy =
  | "realUserInput"
  | "visibleAssistant"
  | "providerContextOnly"
  | "timelineOnly"
  | "hiddenSynthetic";

export interface ConversationProjectionMessage {
  info: {
    metadata?: unknown;
    role?: string;
    semantics?: ConversationProjectionMessageSemantics;
    source?: string;
    summary?: unknown;
    synthetic?: boolean;
    visibility?: string;
  };
  parts?: readonly ConversationProjectionPart[];
}

export interface ConversationProjectionMessageSemantics {
  kind?: string;
  origin?: string;
  providerVisibility?: string;
  source?: string;
  transcriptVisibility?: string;
  uiVisibility?: string;
}

export interface ConversationProjectionPart {
  ignored?: boolean;
  metadata?: unknown;
  summaryMessageId?: string;
  synthetic?: boolean;
  text?: string;
  timelineType?: string;
  type?: string;
}

const MODEL_ONLY_VISIBILITY = "model-only";
const FORK_SOURCE = "fork";
const GOAL_CONTINUATION_REMINDER_PREFIX = '<system-reminder source="goal-continuation">';
const GOAL_CONTINUATION_TEXT_MARKER = "Continue working toward the active session goal.";
const GOAL_STATE_TEXT_MARKER = "Current session goal state";
const TASK_NOTIFICATION_PREFIX = "<task-notification>";
const SUBAGENT_NOTIFICATION_PREFIX = "<subagent-notification>";
const REWIND_NOTICE_MARKERS = ["Conversation rewind applied.", "Workspace rewind applied."];

const PROVIDER_CONTEXT_SYNTHETIC_SOURCES = new Set([
  "agent_listing_delta",
  "agent_control_message",
  "background_task",
  "goal-continuation",
  "goal_completion_verification",
  "goal_state_change",
  "plugin_reference",
  "bot_topic_context",
  "queued_system_notification",
  "resume_goal_state",
  "resume_referenced_session_context",
  "rewind",
  "selection_side_chat",
  "subagent",
  "subagent_message",
  "target_continuation",
  "task_notification",
  "task_status",
  "todo_reminder",
]);

const MODEL_ONLY_TURN_TRIGGER_SOURCES = new Set([
  "background_task",
  "task_notification",
  "subagent",
  "subagent_message",
  "goal-continuation",
  "target_continuation",
]);
const MODEL_ONLY_IN_TURN_PRESENTATIONS = new Set([
  "task_notification_steer",
  "subagent_reply_steer",
]);

export function getConversationMessageProjectionPolicy(
  message: ConversationProjectionMessage,
): ConversationMessageProjectionPolicy {
  const info = message.info;
  const parts = message.parts ?? [];
  const semantics = info.semantics;

  if (semantics?.kind === "compact_summary" || info.summary !== undefined) {
    return "providerContextOnly";
  }

  if (semantics) {
    // Reason for the fix: when an auxiliary conversation copies the parent history it keeps the original kind and only changes uiVisibility to hidden. It used to first judge
    // timeline_event and return timelineOnly, so the parent task's 'Created worktree' and 'Forked from...' would show up in the auxiliary conversation.
    // Explicit hidden takes priority: the copy falls into the providerVisibility branch below, and like other inherited history goes only into the model context.
    if (semantics.kind === "timeline_event" && semantics.uiVisibility !== "hidden") {
      return "timelineOnly";
    }
    if (
      semantics.origin === "real_user" &&
      info.synthetic !== true &&
      info.visibility !== MODEL_ONLY_VISIBILITY
    ) {
      return "realUserInput";
    }
    if (
      info.role === "assistant" &&
      semantics.kind === "assistant_response" &&
      semantics.uiVisibility === "visible" &&
      semantics.transcriptVisibility === "visible"
    ) {
      // A normal assistant enters both the provider context and the visible transcript;
      // providerVisibility must not jump ahead and classify it as model-only, otherwise the cold hydration of a late subscriber would lose the body text.
      return "visibleAssistant";
    }
    if (semantics.providerVisibility === "visible") {
      return "providerContextOnly";
    }
    if (semantics.kind === "fork_notice") {
      return "timelineOnly";
    }
    if (
      semantics.origin === "agent_runtime" ||
      semantics.uiVisibility === "hidden" ||
      semantics.transcriptVisibility === "hidden"
    ) {
      return "hiddenSynthetic";
    }
  }

  if (info.visibility === MODEL_ONLY_VISIBILITY || hasModelOnlyPart(parts)) {
    return "providerContextOnly";
  }

  if (isTimelineOnlyMessage(info, parts)) {
    return "timelineOnly";
  }

  const source = messageSource(info, parts);
  if (source === FORK_SOURCE) {
    return "timelineOnly";
  }
  if (source && PROVIDER_CONTEXT_SYNTHETIC_SOURCES.has(source)) {
    return "providerContextOnly";
  }

  if (hasLegacySystemReminderContextText(parts)) {
    return "providerContextOnly";
  }

  if (
    (info.synthetic === true || parts.some((part) => part.synthetic === true)) &&
    hasLegacyNotificationContextText(parts)
  ) {
    return "providerContextOnly";
  }

  if (info.synthetic === true || parts.some((part) => part.synthetic === true)) {
    return "hiddenSynthetic";
  }

  return info.role === "assistant" ? "visibleAssistant" : "realUserInput";
}

export function isConversationRealUserTurnStarter(message: ConversationProjectionMessage): boolean {
  return (
    message.info.role === "user" &&
    getConversationMessageProjectionPolicy(message) === "realUserInput"
  );
}

/**
 * The unified source policy for which provider-context user carriers really start an independent model-only turn.
 * Both live/cold must consume this one criterion, otherwise a cold recovery would skip the carrier messageId and generate a temporary turn identity.
 */
export function getConversationModelOnlyTurnTriggerSource(
  message: ConversationProjectionMessage,
): string | null {
  if (message.info.role !== "user") return null;
  if (getConversationMessageProjectionPolicy(message) !== "providerContextOnly") {
    return null;
  }
  const parts = message.parts ?? [];
  const inputPresentation =
    stringValue(metadataRecord(message.info.metadata)?.inputPresentation) ??
    parts
      .map((part) => stringValue(metadataRecord(part.metadata)?.inputPresentation))
      .find((value): value is string => Boolean(value));
  // The in-turn notification has a persisted consumed form. Looking only at source would split out a new turn on cold recovery, making the projection differ from the
  // productTurnId of the fork anchor, so consecutive forks are judged ambiguous; unknown markers follow the old rule.
  if (inputPresentation && MODEL_ONLY_IN_TURN_PRESENTATIONS.has(inputPresentation)) return null;
  const source = messageSource(message.info, parts);
  if (source && MODEL_ONLY_TURN_TRIGGER_SOURCES.has(source)) return source;
  // legacy data has no source marker: the notification text prefix is still recovered by the existing background wake semantics.
  if (hasLegacyNotificationContextText(parts)) return "background_task";
  return null;
}

export function isConversationProviderContextOnlyMessage(
  message: ConversationProjectionMessage,
): boolean {
  return getConversationMessageProjectionPolicy(message) === "providerContextOnly";
}

export function isConversationTimelineOnlyMessage(message: ConversationProjectionMessage): boolean {
  return getConversationMessageProjectionPolicy(message) === "timelineOnly";
}

export function isConversationHiddenSyntheticMessage(
  message: ConversationProjectionMessage,
): boolean {
  return getConversationMessageProjectionPolicy(message) === "hiddenSynthetic";
}

function isTimelineOnlyMessage(
  info: ConversationProjectionMessage["info"],
  parts: readonly ConversationProjectionPart[],
): boolean {
  if (info.semantics?.kind === "timeline_event") {
    return true;
  }
  const infoMetadata = metadataRecord(info.metadata);
  if (info.source === FORK_SOURCE || stringValue(infoMetadata?.source) === FORK_SOURCE) {
    return true;
  }
  return parts.some((part) => {
    const metadata = metadataRecord(part.metadata);
    return (
      part.type === "timeline" ||
      hasSessionForkContext(metadata) ||
      (part.type === "compaction" &&
        (typeof metadata?.timelineStatus === "string" || typeof part.summaryMessageId === "string"))
    );
  });
}

function hasModelOnlyPart(parts: readonly ConversationProjectionPart[]): boolean {
  return parts.some((part) => {
    const metadata = metadataRecord(part.metadata);
    return (
      metadata?.visibility === MODEL_ONLY_VISIBILITY ||
      stringValue(metadata?.source) === "goal-continuation"
    );
  });
}

function messageSource(
  info: ConversationProjectionMessage["info"],
  parts: readonly ConversationProjectionPart[],
): string | undefined {
  const infoMetadata = metadataRecord(info.metadata);
  return (
    info.source ??
    stringValue(infoMetadata?.source) ??
    info.semantics?.source ??
    parts
      .map((part) => stringValue(metadataRecord(part.metadata)?.source))
      .find((source): source is string => Boolean(source))
  );
}

function hasLegacySystemReminderContextText(parts: readonly ConversationProjectionPart[]): boolean {
  const text = textFromParts(parts).trimStart();
  return (
    text.startsWith(GOAL_CONTINUATION_REMINDER_PREFIX) ||
    (text.startsWith("<system-reminder>") &&
      (text.includes(GOAL_CONTINUATION_TEXT_MARKER) || text.includes(GOAL_STATE_TEXT_MARKER))) ||
    REWIND_NOTICE_MARKERS.some((marker) => text.includes(marker))
  );
}

function hasLegacyNotificationContextText(parts: readonly ConversationProjectionPart[]): boolean {
  const text = textFromParts(parts).trimStart();
  return text.startsWith(TASK_NOTIFICATION_PREFIX) || text.startsWith(SUBAGENT_NOTIFICATION_PREFIX);
}

function textFromParts(parts: readonly ConversationProjectionPart[]): string {
  return parts
    .filter((part) => part.type === "text" && part.ignored !== true)
    .map((part) => part.text ?? "")
    .join("");
}

function hasSessionForkContext(metadata: unknown): boolean {
  const forkContext = metadataRecord(metadata)?.forkContext;
  return (
    typeof forkContext === "object" &&
    forkContext !== null &&
    !Array.isArray(forkContext) &&
    (forkContext as Record<string, unknown>).kind === "session_fork"
  );
}

function metadataRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
