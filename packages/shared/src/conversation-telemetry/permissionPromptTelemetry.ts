/**
 * The user's response result of the authorization dialog (docs/monitoring/business-monitoring.md "authorization dialog result").
 * It records only the choice the desktop user made on the dialog; responses from Hook, rules, timeout and phone remote control do not go through here.
 * It outputs only enums, counts and tool identifiers, without feedback body, commands or paths.
 */
import { redactTelemetryText } from "../telemetryRedaction.js";

export const PERMISSION_PROMPT_RESULT_EVENT = "permission_prompt_result";

/** The stable optionId -> telemetry enum projected by V4; an unknown optionId is classified by kind. */
const OPTION_BY_ID: Readonly<Record<string, string>> = {
  allowOnce: "allow_once",
  allowAlways: "allow_project",
  allowSession: "allow_session",
  fullAccess: "allow_full_access",
  allowAndSwitchGuarded: "allow_switch_guarded",
  deny: "deny",
  workflowRefine: "workflow_refine",
};
const OPTION_BY_KIND: Readonly<Record<string, string>> = {
  allowOnce: "allow_once",
  allowAlways: "allow_always_other",
  deny: "deny",
};

const MAX_TOOL_IDENTIFIER_LENGTH = 128;
const TOOL_IDENTIFIER_PATTERN = /^[A-Za-z0-9_.:@-]+$/u;
const MODE_SWITCH_VALUES = new Set(["choose", "fullAccessOnly"]);

/** The same identifier as agent_step.tool_name / tool_call_id; a non-conforming value is dropped whole, not truncated. */
function safeIdentifier(value: string | undefined, fallback: string): string {
  if (
    !value ||
    value.length > MAX_TOOL_IDENTIFIER_LENGTH ||
    !TOOL_IDENTIFIER_PATTERN.test(value) ||
    redactTelemetryText(value) !== value
  ) {
    return fallback;
  }
  return value;
}

/**
 * The ACK of a response command: duplicate is the same command redelivered, and the choice has taken effect; noop is when the command inbox / gateway judges there is nothing to do, listed separately and not counted into accepted.
 * Note: when the other end (phone, Hook, timeout) has already closed it first, the CLI's resolveInteraction still returns accepted as an idempotent success
 * (interaction-background.ts), and the client cannot tell them apart, so such a late response is recorded as accepted.
 */
export function resolvePermissionPromptAck(status: string): "accepted" | "noop" | "failed" {
  if (status === "accepted" || status === "duplicate") return "accepted";
  return status === "noop" ? "noop" : "failed";
}

/**
 * Records, by interactionId, when a dialog first appeared in this window, and decides whether a response should be reported. Held at module level by the caller:
 * the timing belongs to the interaction, and is not reset by a session switch or a component remount.
 * - After a response is accepted it is recorded as answered: the dialog only disappears after the snapshot updates, and during that time a double / rapid click would send another response, and the CLI still returns
 *   accepted, so the choice must not be recorded again, and the timing is not restarted.
 * - failed / noop do not count as answered (noop comes from a guard in the inbox or gateway and cannot prove the response was delivered), so later responses are reported as usual,
 *   and keep the original start point.
 * Bounded: when over the limit, the earliest records are dropped. A dialog closed by the other end, a Hook or a timeout is not closed here, and is reclaimed only by the limit;
 * it must not be cleaned up by "not in the current session's pending list" - the table is shared across sessions, and that would clear dialogs still pending in a session the user switched away from.
 */
export function createPermissionPromptShownClock(maxEntries = 256) {
  const shownAt = new Map<string, number>();
  const answered = new Set<string>();
  const trim = (store: {
    size: number;
    keys(): Iterator<string>;
    delete(key: string): boolean;
  }) => {
    if (store.size > maxEntries) store.delete(store.keys().next().value!);
  };
  return {
    markShown(interactionId: string, now: number): void {
      if (shownAt.has(interactionId) || answered.has(interactionId)) return;
      shownAt.set(interactionId, now);
      trim(shownAt);
    },
    /**
     * Called after a response returns: returns whether to report and the timing start point; on accepted it also closes that interaction.
     * An interaction already closed returns report=false.
     */
    claimReport(
      interactionId: string,
      ackStatus: string,
    ): { report: false } | { report: true; shownAt: number | undefined } {
      if (answered.has(interactionId)) return { report: false };
      const startedAt = shownAt.get(interactionId);
      if (resolvePermissionPromptAck(ackStatus) === "accepted") {
        shownAt.delete(interactionId);
        answered.add(interactionId);
        trim(answered);
      }
      return { report: true, shownAt: startedAt };
    },
  };
}

export function resolvePermissionPromptOption(option: { optionId: string; kind?: string }): string {
  return OPTION_BY_ID[option.optionId] ?? OPTION_BY_KIND[option.kind ?? ""] ?? "other";
}

export function buildPermissionPromptResultTelemetryEvent(input: {
  sessionId: string;
  /** The sourceCommandId of the turn the dialog is in; empty when unavailable, and the data side can link agent_step by tool_call_id. */
  messageId?: string;
  toolName: string;
  toolCallId: string;
  option: { optionId: string; kind?: string };
  feedback?: string;
  /** The request comes from a sub-agent (answered in the parent session's dialog). */
  fromSubagent: boolean;
  askMode?: string;
  modeSwitch?: string;
  /** The time the dialog first appeared in this window and the response time (renderer clock), in milliseconds. */
  shownAt?: number;
  respondedAt: number;
  /** The ACK status of resolveInteraction; pass "failed" on a transport exception. */
  ackStatus: string;
}): {
  elementName: typeof PERMISSION_PROMPT_RESULT_EVENT;
  eventRegion: "chat";
  eventType: "result";
  eventExtraDetail: Record<string, string>;
  talkId: string;
  messageId?: string;
} {
  const option = resolvePermissionPromptOption(input.option);
  const waitMs =
    typeof input.shownAt === "number" && Number.isFinite(input.shownAt)
      ? String(Math.max(0, Math.round(input.respondedAt - input.shownAt)))
      : "";
  return {
    elementName: PERMISSION_PROMPT_RESULT_EVENT,
    eventRegion: "chat",
    eventType: "result",
    talkId: input.sessionId,
    ...(input.messageId ? { messageId: input.messageId } : {}),
    eventExtraDetail: {
      option,
      // Only records whether a reason was written; blank does not count. Feedback is passed to the model only on reject / Refine, and what is filled in on approve is ignored.
      has_feedback:
        (option === "deny" || option === "workflow_refine") && input.feedback?.trim() ? "1" : "0",
      tool_name: safeIdentifier(input.toolName, "other"),
      tool_call_id: safeIdentifier(input.toolCallId, ""),
      from_subagent: input.fromSubagent ? "1" : "0",
      ask_mode: safeIdentifier(input.askMode, ""),
      mode_switch: MODE_SWITCH_VALUES.has(input.modeSwitch ?? "") ? input.modeSwitch! : "",
      wait_ms: waitMs,
      ack: resolvePermissionPromptAck(input.ackStatus),
    },
  };
}
