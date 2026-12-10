/**
 * The model-side error policy table inside workflows.
 *
 * The classifier (failure-classifier.ts) answers "should the main conversation auto-retry"; this table answers
 * "should the workflow stop and find a human". The two tables give opposite answers on 3008/3009/3010 (concurrency caps), which is exactly
 * this module's reason to exist: workflow sub-agents and tool-side requests hold an unlimited retry budget (\`modelRetryBudget\`),
 * and for them only **deterministic errors that need a human** are worth stopping the run; everything else (TLS, 5xx, rate limits,
 * network errors) retries internally, with the stall notification as the escape hatch. A business code the classifier does not know is the exception: within one request it
 * stops after **consecutive** occurrences up to {@link WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE}.
 *
 * The runner (the attempt loop's retry gate) and the bootstrap driver (which classifies rejects into stopRun / askFailed)
 * share **the same** function: a failure the runner judges retry never arrives at the driver as stop; a failure the runner judges stop
 * is always judged stop by the policy table at the driver (same function, same input: the consecutive count travels with the adapter error's
 * \`unrecognizedCodeStreak\`).
 */

import { ModelErrorCode, ModelFailureReason } from "@spark/contracts";
import type { ClassifiedModelFailure } from "./failure-classifier.js";
import { isRetryableFailure } from "./failure-classifier.js";
import type { ModelRetryBudget } from "@spark/contracts";
import { isUnboundedRetryBudget } from "./retry-budget.js";

/** \`ProviderStop\`'s judgment key: the notification copy table picks its sentence by it (not by reason).*/
export type WorkflowProviderStopKind =
  | "auth"
  | "not_configured"
  | "model_unavailable"
  | "invalid_request"
  | "quota"
  | "other";

/**
 * Quota-class business codes (one row of the Stop set). Deliberately maintained **separately** from failure-provider-business-codes.ts's
 * TERMINAL_RATE_LIMIT_MAPPING: that table decides the main conversation does not auto-retry; this table decides the
 * workflow stops to wait for a quota reset / top-up. 1005 is invalid_request in the classifier, so here it must be judged by code first
 * quota, then reason.
 */
export const WORKFLOW_QUOTA_PROVIDER_CODES: ReadonlySet<string> = new Set([
  "1005",
  "1308",
  "1310",
  "1313",
  "1316",
  "1317",
  "1318",
  "1319",
  "1320",
  "1321",
  "2056",
  "20097",
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "exceeded_current_quota_error",
]);

/**
 * The cap on **consecutive** occurrences within one request of a business code the classifier does not know (reason = unknown with a business code), first occurrence included.
 *
 * Root cause (2026-10-16 incident): the server deterministically returned 1113 to a batch of accounts, the classifier did not know it, and the workflow's unlimited
 * budget kept retrying, so the run hung forever with only a stall notification. An unknown code may be transient, so it does not stop on the first occurrence;
 * after 10 consecutive unknown codes within one request (about 6 minutes with backoff when it is the only one), it is treated as deterministic and stops with kind
 * \`other\` (Resume-able). It counts **consecutive** occurrences, not attempt count: one different failure in between (network error,
 * 5xx, rate limit) restarts the count: "9 network errors then one unknown code" counts as 1 and must not stop (MR !3072 review).
 * Same order of magnitude as the main conversation's \`DEFAULT_MAX_RETRIES = 10\`.
 */
export const WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE = 10;

/** Whether this failure is "a business code the classifier does not know": reason = unknown with a provider business code.*/
export function isUnrecognizedProviderCodeFailure(
  failure: Pick<ClassifiedModelFailure, "reason">,
  providerCode: string | undefined,
): boolean {
  return failure.reason === ModelFailureReason.Unknown && providerCode !== undefined;
}

/**
 * The runner updates the consecutive count after every failure: +1 when this one is still an unknown business code, zeroed otherwise. The count lives only in one request's
 * attempt loop (a success ends the loop); the runner passes it to the policy table and carries it to the driver with the adapter error.
 */
export function nextUnrecognizedCodeStreak(
  previous: number,
  failure: Pick<ClassifiedModelFailure, "reason">,
  providerCode: string | undefined,
): number {
  return isUnrecognizedProviderCodeFailure(failure, providerCode) ? previous + 1 : 0;
}

/** The "provider not configured / invalid selection" family of ModelErrorCode (reason is not necessarily provider_not_configured).*/
const NOT_CONFIGURED_ERROR_CODES: ReadonlySet<string> = new Set([
  ModelErrorCode.ProviderNotFound,
  ModelErrorCode.ProviderNotConfigured,
  ModelErrorCode.ModelConfigMissing,
  ModelErrorCode.InvalidModelSelection,
  ModelErrorCode.ModelRequestAuthMissing,
]);

export type WorkflowModelFailurePolicy =
  | { decision: "retry" }
  | { decision: "stop"; kind: WorkflowProviderStopKind }
  /** Reached only when core compression already failed: the node fails with \`ContextLimit\`, catchable by script, errored when uncaught.*/
  | { decision: "context_exceeded" }
  | { decision: "cancelled" };

/**
 * The policy table itself. Inputs are the classifier's result (only code / reason / retryable are read), the provider business code, and
 * how many times an unknown business code has appeared consecutively within this request, this one included (default 1; only unknown codes read it, see
 * {@link nextUnrecognizedCodeStreak}）。
 * Order matters: cancellation first (it is not an error); quota is judged by **code**, before reason (1005's reason is
 * invalid_request); the rest by reason / code; everything outside the table = retry.
 */
export function resolveWorkflowModelFailurePolicy(
  failure: Pick<ClassifiedModelFailure, "code" | "reason" | "retryable">,
  providerCode: string | undefined,
  unrecognizedCodeStreak = 1,
): WorkflowModelFailurePolicy {
  if (failure.reason === ModelFailureReason.Cancelled) return { decision: "cancelled" };
  if (providerCode !== undefined && WORKFLOW_QUOTA_PROVIDER_CODES.has(providerCode)) {
    return { decision: "stop", kind: "quota" };
  }
  if (failure.reason === ModelFailureReason.AuthFailed) return { decision: "stop", kind: "auth" };
  if (
    failure.reason === ModelFailureReason.ProviderNotConfigured ||
    NOT_CONFIGURED_ERROR_CODES.has(failure.code)
  ) {
    return { decision: "stop", kind: "not_configured" };
  }
  if (failure.code === ModelErrorCode.ModelNotFound) {
    return { decision: "stop", kind: "model_unavailable" };
  }
  if (failure.reason === ModelFailureReason.ContextExceeded)
    return { decision: "context_exceeded" };
  // "Invalid request" means only the provider's rejection of the **request** (3001, HTTP 400/422). \`invalid_model_response\`
  // is also marked invalid_request by the classifier, but that is a **response** parse failure: asking again likely fixes it, so retry.
  if (
    failure.reason === ModelFailureReason.InvalidRequest &&
    failure.code !== ModelErrorCode.InvalidModelResponse
  ) {
    return { decision: "stop", kind: "invalid_request" };
  }
  if (
    isUnrecognizedProviderCodeFailure(failure, providerCode) &&
    unrecognizedCodeStreak >= WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE
  ) {
    return { decision: "stop", kind: "other" };
  }
  return { decision: "retry" };
}

/**
 * The runner retry gate's replacement point: a bounded budget keeps reading the classifier's \`retryable\` (the main conversation is untouched); an unlimited
 * budget (workflow traffic) reads the policy table instead: \`retry\` means retryable, \`stop\` / \`context_exceeded\` means no retry.
 * Cancellation is short-circuited by the caller before this (both runners already do).
 */
export function retryAllowedByFailurePolicy(
  failure: ClassifiedModelFailure,
  retryBudget: ModelRetryBudget | undefined,
  providerCode: string | undefined,
  unrecognizedCodeStreak?: number,
): boolean {
  if (!isUnboundedRetryBudget(retryBudget)) return isRetryableFailure(failure);
  return (
    resolveWorkflowModelFailurePolicy(failure, providerCode, unrecognizedCodeStreak).decision ===
    "retry"
  );
}

/** The facts the driver side reads from the adapter error: the policy verdict plus the fields needed to build \`ProviderStopDetails\`.*/
export interface WorkflowModelFailureInspection {
  policy: WorkflowModelFailurePolicy;
  /** Values of contracts \`ModelFailureReason\`.*/
  reason: string;
  providerCode?: string;
  providerId?: string;
  modelId?: string;
  /** The adapter error's message (the provider's original text under a mapped business code).*/
  rawMessage?: string;
  /**
   * The reset moment for quota-class codes (epoch ms): Retry-After first, otherwise read from the provider's original text ({@link parseQuotaResetAt}).
   * Both sources must land inside {@link isPlausibleQuotaResetAt}'s window.
   */
  resetAt?: number;
}

/** The plausible window for a quota reset moment: one day in the past (clock skew) to 35 days ahead (weekly, monthly quotas). Values outside are untrustworthy.*/
const QUOTA_RESET_PAST_TOLERANCE_MS = 24 * 60 * 60 * 1000;
const QUOTA_RESET_MAX_AHEAD_MS = 35 * 24 * 60 * 60 * 1000;

/**
 * Whether the reset moment lands inside the plausible window. Retry-After and original-text sources share this one check: an abnormal or malicious
 * header (for example years of seconds) must not write an absurd moment into the stop record more easily than the original text can (MR !3072 review SG-01).
 */
export function isPlausibleQuotaResetAt(at: number, now: number): boolean {
  return (
    Number.isFinite(at) &&
    at >= now - QUOTA_RESET_PAST_TOLERANCE_MS &&
    at <= now + QUOTA_RESET_MAX_AHEAD_MS
  );
}
/** The reset moment in the original text, such as the Chinese "your quota will reset at 2026-10-15 18:50:42" message (1308 / 1310 / 1316 etc.).*/
const QUOTA_RESET_TIME_PATTERN = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/u;
/** The time is read only when the original text is genuinely about a "reset" (the matched Chinese keyword), so other timestamps are not mistaken for the reset moment.*/
const QUOTA_RESET_WORD_PATTERN = /重置|reset/iu;
/**
 * The copy comes from the bigmodel server, and its time carries no timezone, so it is interpreted as Beijing time. Evidence (2026-10-15 production sample):
 * \`[1308][...Chinese quota-reset text naming 2026-10-15 18:50:42...][20261015175300...]\`: within the same original message, the request id's
 * time prefix is 17:53:00, matching the user's Beijing time, and the reset moment falls within the hour after it.
 */
const QUOTA_RESET_TIME_UTC_OFFSET = "+08:00";

/**
 * Reads the reset moment (epoch ms) from a quota error's provider original text. Returns undefined when unreadable or outside the plausible window:
 * better to leave it empty than to let a workflow auto-resume at an absurd moment.
 */
export function parseQuotaResetAt(message: string, now: number): number | undefined {
  if (!QUOTA_RESET_WORD_PATTERN.test(message)) return undefined;
  const match = QUOTA_RESET_TIME_PATTERN.exec(message);
  if (match === null) return undefined;
  const at = Date.parse(`${match[1]}T${match[2]}${QUOTA_RESET_TIME_UTC_OFFSET}`);
  return isPlausibleQuotaResetAt(at, now) ? at : undefined;
}

/**
 * Reads the adapter error by **shape** (\`AiSdkModelAdapterError\`: \`name\` + \`context.reason\` ...), directly or
 * within one \`cause\` layer; bootstrap and adapters may hold two class definitions (dist boundary), and shape does not drift.
 * Returns undefined when it is not a model-layer error (the driver classifies it as DriverError as usual).
 */
export function inspectWorkflowModelFailure(
  error: unknown,
): WorkflowModelFailureInspection | undefined {
  const direct = readAdapterError(error);
  const found =
    direct ?? readAdapterError((error as { cause?: unknown } | undefined)?.cause ?? undefined);
  if (found === undefined) return undefined;
  const { context, code, message } = found;
  const reason = stringValue(context.reason);
  if (reason === undefined) return undefined;
  const providerCode = codeValue(context.providerCode);
  // How many times the unknown business code had consecutively appeared when the runner gave up (the runner writes it into context via toAdapterError): read from the same number as the runner
  // gate.
  const unrecognizedCodeStreak =
    typeof context.unrecognizedCodeStreak === "number" ? context.unrecognizedCodeStreak : undefined;
  const policy = resolveWorkflowModelFailurePolicy(
    {
      code: code as ClassifiedModelFailure["code"],
      reason: reason as ClassifiedModelFailure["reason"],
      retryable: context.retryable === true,
    },
    providerCode,
    unrecognizedCodeStreak,
  );
  const retryAfterMs = context.retryAfterMs;
  const inspection: WorkflowModelFailureInspection = { policy, reason };
  if (providerCode !== undefined) inspection.providerCode = providerCode;
  const providerId = stringValue(context.providerId);
  if (providerId !== undefined) inspection.providerId = providerId;
  const modelId = stringValue(context.modelId);
  if (modelId !== undefined) inspection.modelId = modelId;
  if (message.length > 0) inspection.rawMessage = message;
  if (policy.decision === "stop" && policy.kind === "quota") {
    // Retry-After is a relative duration given by the provider, the most accurate; without it, or when the computed moment falls outside the plausible window, it falls back to the
    // absolute moment in the original text. The reset moment is the sole basis for auto-resume (bootstrap's dynamic-workflow-quota-resume.ts); with neither,
    // there is no resume, only a notification.
    const now = Date.now();
    const fromHeader =
      typeof retryAfterMs === "number" &&
      retryAfterMs > 0 &&
      isPlausibleQuotaResetAt(now + retryAfterMs, now)
        ? now + retryAfterMs
        : undefined;
    const resetAt = fromHeader ?? parseQuotaResetAt(message, now);
    if (resetAt !== undefined) inspection.resetAt = resetAt;
  }
  return inspection;
}

function readAdapterError(
  error: unknown,
): { context: Record<string, unknown>; code: string; message: string } | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const candidate = error as {
    name?: unknown;
    code?: unknown;
    context?: unknown;
    message?: unknown;
  };
  if (candidate.name !== "AiSdkModelAdapterError") return undefined;
  const context =
    typeof candidate.context === "object" && candidate.context !== null
      ? (candidate.context as Record<string, unknown>)
      : {};
  return {
    context,
    code: typeof candidate.code === "string" ? candidate.code : "",
    message: typeof candidate.message === "string" ? candidate.message : "",
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** A provider business code may be a number (verbatim response body) or a string; unified into a string key.*/
function codeValue(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return stringValue(value);
}
