/* The off-peak queueing protocol applies only to requests that explicitly declare off-peak-queue.
   and the Host ends the current task without auto-requeueing. Other providers do not adopt these business-code semantics.
   and the Host ends the current task without auto-requeueing. Other providers do not adopt these business-code semantics.*/
import { isOffPeakTicketExpiredCode } from "@spark/shared";
import type { ClassifiedModelFailure } from "./failure-classifier.js";
import { isProviderBusinessError } from "./model-execution.js";

/**
 * Warning: same-name constants here and desktop-side @spark/shared/src/off-peak-types.ts share values across packages (wire contract):
 * providerId is injected with the per-turn runtimeModel, and error markers return with the task terminal error text; changes must stay in sync on both sides.
 */
export const OFF_PEAK_TICKET_EXPIRED_MARKER = "off-peak-ticket-expired";

/** Single queue-wait clamp (D24 rule 2): min(Retry-After, 5min); a conservative 60s probe when there is no Retry-After.*/
export const OFF_PEAK_QUEUE_WAIT_CAP_MS = 5 * 60_000;
export const OFF_PEAK_QUEUE_WAIT_DEFAULT_MS = 60_000;

export type OffPeakFailureDecision =
  | { kind: "queued"; delayMs: number }
  | { kind: "ticketExpired" };

/**
 * Judges off-peak-specific failure semantics; a non idle-plan provider always returns null (zero impact).
 * error must be the raw error after unwrapRetryError (only a ProviderBusinessError exposes the business code).
 */
export function resolveOffPeakFailureDecision(params: {
  offPeak: boolean;
  failure: ClassifiedModelFailure;
  error: unknown;
}): OffPeakFailureDecision | null {
  if (!params.offPeak) return null;
  const businessCode = isProviderBusinessError(params.error)
    ? params.error.providerCode
    : undefined;
  // 3102/3106 are distinguished per the new contract; 3001 stays only for old-gateway compatibility, and the new 3104 invalid ticket is not classified as expired.
  if (isOffPeakTicketExpiredCode(businessCode) || businessCode === "3001") {
    return { kind: "ticketExpired" };
  }
  // The true queueing signal = HTTP 429 (3105 carrying Retry-After); a bare 429 with no business code is treated as queueing too.
  if (businessCode === "3105" || params.failure.statusCode === 429) {
    return {
      kind: "queued",
      delayMs: Math.min(
        params.failure.retryAfterMs ?? OFF_PEAK_QUEUE_WAIT_DEFAULT_MS,
        OFF_PEAK_QUEUE_WAIT_CAP_MS,
      ),
    };
  }
  return null;
}

export function offPeakTicketExpiredMessage(original: string): string {
  return `${OFF_PEAK_TICKET_EXPIRED_MARKER}: ${original}`;
}
