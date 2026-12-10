// ── Old protocol compatibility surface (transition period) ──────────────────────────────
// The remaining 11 exports: goal iteration / visible message projection functions.
// Consumers: sparkTaskServiceAdapter/sparkSessionProjection/sparkTaskIndexSyncer,
// the CLI bootstrap session-mapper. textFromSparkMessageParts has moved to
// forge-protocol-legacy-types.ts (the surviving surface). This file shares its lifecycle with the old projection stack.
import type { SparkSessionGoal } from "./forge-protocol/index.js";
import { getConversationMessageProjectionPolicy } from "./conversation-message-projection-policy.js";
import {
  type SparkMessageWithParts,
  textFromSparkMessageParts,
} from "./forge-protocol-legacy-types.js";

const GOAL_CONTINUATION_REMINDER_PREFIX = '<system-reminder source="goal-continuation">';
const GOAL_CONTINUATION_TEXT_MARKER = "Continue working toward the active session goal.";
const GOAL_STATE_TEXT_MARKER = "Current session goal state";
const SUBAGENT_MESSAGE_SOURCE = "subagent_message";

export function isSparkGoalContinuationReminderText(text: string): boolean {
  const normalized = text.trimStart();
  if (normalized.startsWith(GOAL_CONTINUATION_REMINDER_PREFIX)) {
    return true;
  }
  return (
    normalized.startsWith("<system-reminder>") && normalized.includes(GOAL_CONTINUATION_TEXT_MARKER)
  );
}

export function isSparkGoalContinuationReminderMessage(message: SparkMessageWithParts): boolean {
  return (
    message.info.role === "user" &&
    (message.info.source === "goal-continuation" ||
      String(message.info.metadata?.["source"] ?? "") === "goal-continuation" ||
      isSparkGoalContinuationReminderText(textFromSparkMessageParts(message.parts)))
  );
}

export function isSparkGoalStateReminderText(text: string): boolean {
  const normalized = text.trimStart();
  return normalized.startsWith("<system-reminder>") && normalized.includes(GOAL_STATE_TEXT_MARKER);
}

export function isSparkGoalModelOnlyReminderMessage(message: SparkMessageWithParts): boolean {
  return (
    message.info.role === "user" &&
    (isSparkGoalContinuationReminderMessage(message) ||
      isSparkGoalStateReminderText(textFromSparkMessageParts(message.parts)))
  );
}

export function isSparkModelOnlySyntheticUserMessage(message: SparkMessageWithParts): boolean {
  if (
    message.info.role === "user" &&
    (String(message.info.source ?? "") === SUBAGENT_MESSAGE_SOURCE ||
      String(message.info.metadata?.["source"] ?? "") === SUBAGENT_MESSAGE_SOURCE ||
      message.parts.some(
        (part) =>
          part.type === "text" &&
          String(part.metadata?.["source"] ?? "") === SUBAGENT_MESSAGE_SOURCE,
      ))
  ) {
    return true;
  }
  const policy = getConversationMessageProjectionPolicy(message);
  return policy === "providerContextOnly" || policy === "hiddenSynthetic";
}

export function isSparkCompactSummaryMessage(message: SparkMessageWithParts): boolean {
  return (
    message.info.role === "user" &&
    message.parts.some((part) => {
      if (part.type !== "compaction") {
        return false;
      }
      const timelineStatus = part.metadata?.["timelineStatus"];
      // A compact summary user message is the model context after compaction, not user-visible input.
      // A lifecycle part that is really to be rendered into the timeline carries timelineStatus, and is carried by an assistant message.
      return typeof timelineStatus !== "string";
    })
  );
}

export function getSparkUserVisibleMessages(
  messages: readonly SparkMessageWithParts[],
  _options: { target?: SparkSessionGoal | null } = {},
): SparkMessageWithParts[] {
  const visibleMessages: SparkMessageWithParts[] = [];
  for (const message of messages) {
    if (isSparkModelOnlySyntheticUserMessage(message) || isSparkCompactSummaryMessage(message)) {
      // /goal continuation, background tasks, sub-agents, rewind notifications and the compact summary
      // are all context that the runtime injects for the model to keep reasoning, not the user's real query; the visible projection must filter them out,
      // to avoid rendering them as a right-side user bubble or taking up timeline position when a snapshot / remote control restores.
      continue;
    }
    visibleMessages.push(message);
  }
  return visibleMessages;
}

export function getSparkGoalIterationByAssistantMessageId(
  messages: readonly SparkMessageWithParts[],
  options: { maxGoalIteration?: number; target?: SparkSessionGoal | null } = {},
): Map<string, number> {
  const target = options.target ?? null;
  if (!target) {
    return new Map();
  }

  const iterationByAssistantId = new Map<string, number>();
  const sortedMessages = [...messages].sort(compareSparkMessagesByCreatedTime);
  const inactiveAt = target.status === "active" ? null : target.updatedAt;
  let currentIteration = 0;
  let pendingVisibleGoalUserIteration = false;

  for (const message of sortedMessages) {
    if (message.info.role === "user") {
      if (isSparkGoalContinuationReminderMessage(message)) {
        // The goal continuation boundary comes only from Continue/source=goal-continuation;
        // Current session goal state is a status hint injected repeatedly within the same round, and must not advance the iteration number here.
        currentIteration += 1;
        pendingVisibleGoalUserIteration = false;
        continue;
      }
      if (isVisibleRealGoalUserMessage(message, target)) {
        // The new protocol persists both the visible /goal input and the model-only continuation.
        // The visible input is used only to fill in the first boundary when an old snapshot lacks a continuation, and must not be stacked with the continuation to count two rounds.
        pendingVisibleGoalUserIteration = true;
      }
      continue;
    }

    if (message.info.role !== "assistant") {
      continue;
    }
    if (inactiveAt !== null && message.info.time.created > inactiveAt) {
      // An ordinary follow-up after the goal stops/completes is still within the same session, and must not keep inheriting the old goal round.
      // Otherwise, when a snapshot is restored, the follow-up reply would be treated by the history area as "the Nth iteration", looking like it was folded by the old completion rule.
      continue;
    }
    if (pendingVisibleGoalUserIteration) {
      currentIteration += 1;
      pendingVisibleGoalUserIteration = false;
    }
    if (currentIteration === 0 && message.info.time.created >= target.createdAt) {
      // In an old session the goal creation input may have no `/goal` visible bubble, or its time may be earlier than target.createdAt.
      // The assistant after the first goal must still be assigned to iteration 1, otherwise the history area would fall back to the ordinary "Worked".
      currentIteration = 1;
    }
    if (currentIteration > 0) {
      // The assistant message bucket is used only for history state display, and must not advance the goal round to
      // the next round that the verifier timeline has not yet confirmed; after a new session passes maxGoalIteration it converges to the verifier limit.
      const boundedIteration =
        options.maxGoalIteration && options.maxGoalIteration > 0
          ? Math.min(currentIteration, options.maxGoalIteration)
          : currentIteration;
      iterationByAssistantId.set(message.info.messageId, boundedIteration);
    }
  }

  return iterationByAssistantId;
}

export interface SparkGoalIterationCountTimelineItem {
  goalIteration?: number;
  status: "started" | "completed" | "failed_closed" | "cancelled";
  verification?: { passed?: boolean | null } | null;
}

export function getSparkGoalActiveIterationCount(input: {
  targetStatus?: string | null;
  timeline?: readonly SparkGoalIterationCountTimelineItem[] | null;
}): number {
  if (!input.targetStatus) {
    return 0;
  }
  const timeline = input.timeline ?? [];
  if (timeline.length === 0) {
    return 1;
  }
  const latest = timeline[timeline.length - 1];
  if (!latest) {
    return 1;
  }
  const latestIteration = latest.goalIteration ?? timeline.length;
  if (latest.status === "started") {
    return latestIteration;
  }
  if (
    (latest.status === "completed" && latest.verification?.passed === true) ||
    input.targetStatus === "complete"
  ) {
    return latestIteration;
  }
  if (input.targetStatus !== "active") {
    // stop first changes the target to paused, and then closes the running verifier out as cancelled.
    // A non-active target does not auto-continue, and a cancelled/failed verifier must not be pre-projected into the next round.
    return latestIteration;
  }
  return latestIteration + 1;
}

function compareSparkMessagesByCreatedTime(
  left: SparkMessageWithParts,
  right: SparkMessageWithParts,
) {
  const diff = left.info.time.created - right.info.time.created;
  if (diff !== 0) {
    return diff;
  }
  return left.info.messageId.localeCompare(right.info.messageId);
}

function isVisibleRealGoalUserMessage(message: SparkMessageWithParts, target: SparkSessionGoal) {
  if (
    message.info.role !== "user" ||
    getConversationMessageProjectionPolicy(message) !== "realUserInput"
  ) {
    return false;
  }

  const createdAt = message.info.time.created;
  const nearGoalStart = createdAt >= target.createdAt - 30_000;
  if (!nearGoalStart) {
    return false;
  }

  return true;
}

export function resolveSparkVisibleSessionTitle(input: {
  title?: string;
  messages: readonly SparkMessageWithParts[];
  target?: SparkSessionGoal | null;
  fallback?: string;
}): string {
  const normalizedTitle = input.title?.trim() ?? "";
  if (
    normalizedTitle &&
    !isSparkGoalContinuationReminderText(normalizedTitle) &&
    !isSparkGoalStateReminderText(normalizedTitle)
  ) {
    return normalizedTitle;
  }

  const firstUser = input.messages.find(
    (message) =>
      message.info.role === "user" &&
      getConversationMessageProjectionPolicy(message) === "realUserInput" &&
      !isSparkGoalModelOnlyReminderMessage(message),
  );
  const firstUserText = textFromSparkMessageParts(firstUser?.parts ?? []).trim();
  if (firstUserText) {
    return firstUserText.slice(0, 80);
  }

  const objective = input.target?.objective.trim() ?? "";
  if (objective) {
    return objective.slice(0, 80);
  }

  return input.fallback ?? "New session";
}
