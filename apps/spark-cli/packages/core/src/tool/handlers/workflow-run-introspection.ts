// ============================================================
// The shared surface of the Workflow run introspection tools (ListWorkflowRuns / GetWorkflowRun).
// ============================================================
//
// Three things must be shared verbatim, so they live here instead of being written once per handler:
//
//   1. **The business failure for absent capability**. "Port absent" (journal unavailable -> the run service is never constructed) and
//      "port present but method absent" (a journal without introspection queries) are the same thing to the model: this session lacks the capability.
//      Two tools, two criteria, one piece of copy.
//   2. **Failure codes**. `ToolHandlerFailure.errorCode` is typed number (the executor-side
//      `isToolHandlerFailure` accepts a number), so the two stable discriminant keys
//      (`workflow_introspection_unavailable` / `run_not_found`) land on the message prefix -
//      the only discriminant position the model and logs can read.
//   3. **Async guidance copy**. Both tool descriptions must make clear "this session's runs auto-deliver a notification carrying the artifacts";
//      forked copy would hand the model two sets of default behavior.

import { escapeXml } from "../../runtime-task/notification.js";
import type { ToolHandlerFailure } from "../types.js";

/**
 * Business failure codes. The numbers themselves never reach the model (the executor projects them into `code: "1"`); the discriminant key is the message prefix.
 * The two codes must differ: absent capability and unknown run are two things the model handles separately.
 */
const WORKFLOW_RUN_INTROSPECTION_ERROR_CODE = {
  INTROSPECTION_UNAVAILABLE: 1,
  RUN_NOT_FOUND: 2,
} as const;

/**
 * "This session has no workflow introspection capability." **Never** silently return an empty list: that would let the model merge "this project never ran
 * a workflow" and "this session cannot read workflows" into one conclusion (the same reason as CreateWorkflow's visible degradation).
 */
export function workflowIntrospectionUnavailableFailure(): ToolHandlerFailure {
  return {
    result: false,
    errorCode: WORKFLOW_RUN_INTROSPECTION_ERROR_CODE.INTROSPECTION_UNAVAILABLE,
    message:
      "workflow_introspection_unavailable: this session cannot read workflow runs — workflow execution is not available here, so no run history is reachable. This is a capability gap, not an empty project.",
  };
}

export function workflowRunNotFoundFailure(runId: string): ToolHandlerFailure {
  return {
    result: false,
    errorCode: WORKFLOW_RUN_INTROSPECTION_ERROR_CODE.RUN_NOT_FOUND,
    message: `run_not_found: no workflow run with ID ${runId} exists for this project. Use ListWorkflowRuns to see the runs that do.`,
  };
}

/**
 * The async guidance shared by both tool descriptions.
 *
 * Polling is not disabled - when the user explicitly asks to watch an in-flight run it remains the right move; this only sets the default.
 */
export const WORKFLOW_RUN_INTROSPECTION_STEERING = [
  "Runs this session starts settle on their own: you receive a completion notification carrying the final output. Do NOT poll this tool while waiting for one — continue with other work.",
  "Reach for it when: (a) the user asks how a workflow is going, (b) you want to review this project's earlier runs, including ones other sessions started, (c) a completion notification was truncated and you need the run's full record by ID.",
].join("\n");

/**
 * epoch ms -> ISO 8601 (UTC). Structured output carries timestamps as epoch ms (the journal's verbatim facts); the model surface gets
 * ISO: the form from which it can read "how long ago" directly, without mental arithmetic on a 13-digit string.
 *
 * Bad values (NaN / out of range) fall back to the raw number instead of throwing - one timestamp should not fail the whole tool result.
 */
export function formatWorkflowRunTimestamp(epochMs: number): string {
  if (!Number.isFinite(epochMs)) return String(epochMs);
  try {
    return new Date(epochMs).toISOString();
  } catch {
    return String(epochMs);
  }
}

/** The duration ladder. Defined once, shared by the summary and the formatter - two copies would fork on some future tuning. */
const DURATION_MS = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
} as const;

function padTwo(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * Milliseconds -> a human-readable duration (`40s` / `5m 10s` / `2h 15m` / `3d 2h`).
 *
 * Only two levels are kept: a reader wants magnitude, not precision, and "1h 02m 03s" would have them counting digits. Minutes and seconds zero-pad
 * (sub-units of the same base 60; unpadded, `1m 5s` and `1m 50s` are hard to tell apart at a glance), hours under a day do not.
 * Non-finite and negative values (clock rollback) fold to 0; a timestamp must never turn the whole tool result into NaN.
 */
export function formatWorkflowRunDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (total < DURATION_MS.minute) return `${Math.floor(total / DURATION_MS.second)}s`;
  if (total < DURATION_MS.hour) {
    const minutes = Math.floor(total / DURATION_MS.minute);
    const seconds = Math.floor((total % DURATION_MS.minute) / DURATION_MS.second);
    return `${minutes}m ${padTwo(seconds)}s`;
  }
  if (total < DURATION_MS.day) {
    const hours = Math.floor(total / DURATION_MS.hour);
    const minutes = Math.floor((total % DURATION_MS.hour) / DURATION_MS.minute);
    return `${hours}h ${padTwo(minutes)}m`;
  }
  const days = Math.floor(total / DURATION_MS.day);
  const hours = Math.floor((total % DURATION_MS.day) / DURATION_MS.hour);
  return `${days}d ${hours}h`;
}

/**
 * "How long ago". Returns `undefined` when `at` is absent or not finite - the read side **omits the whole segment** for that age,
 * rather than rendering a 0 or "unknown": an old journal without timestamps cannot state an age, and that is a fact.
 */
export function formatRelativeAge(now: number, at: number | undefined): string | undefined {
  if (at === undefined || !Number.isFinite(at) || !Number.isFinite(now)) return undefined;
  return `${formatWorkflowRunDuration(now - at)} ago`;
}

/** Formats the ISO moment and the relative age; when the age is unknowable only the ISO moment shows. */
export function formatWorkflowRunInstant(now: number, at: number): string {
  const age = formatRelativeAge(now, at);
  const iso = formatWorkflowRunTimestamp(at);
  return age === undefined ? iso : `${iso} (${age})`;
}

/**
 * Thousands separators. `toLocaleString`'s result depends on the host's ICU data, while every character on the model surface must be
 * pinnable byte-for-byte by tests, so the commas are inserted here.
 */
export function formatWorkflowRunCount(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  const sign = value < 0 ? "-" : "";
  const digits = String(Math.trunc(Math.abs(value)));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

/**
 * XML-ish attributes. Values fold whitespace into single spaces before escaping: a newline inside an attribute would break the "one run per line" layout,
 * and label is free text (a user-given name or the script's first line).
 */
export function workflowRunAttribute(name: string, value: string | number | boolean): string {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : String(value);
  return `${name}="${escapeXml(text)}"`;
}

/**
 * Escaping **reuses** the one in runtime-task's notification projection (notification.ts): both are the same class of
 * XML-ish model-surface projection, and an escaping table copied a second time would only fork on some future tweak.
 */
export { escapeXml as escapeWorkflowRunText };
