import type {
  ModelRequestAdmission,
  ModelRequestAdmissionTicket,
  ModelRequestTarget,
} from "@spark/contracts";

/**
 * The admission of one attempt.
 *
 * The runner calls \`admitAttempt\` **before** sending each attempt and sends the request only after getting a ticket; when the attempt ends (success, failure, throw, consumer
 * abandoning the stream early) it calls \`release\`: no ticket is held during the backoff sleep, so the process-level cap constrains the in-flight
 * request count the provider truly sees. The ticket is also that attempt's status-event sink: \`publishModelStatus\` delivers the attempt's events to it too (see
 * \`statusPublishOptions\`), and the governor judges the outcome from them; \`release\` is just the backstop, idempotent.
 *
 * Returns a no-op implementation when the request has no \`modelRequestAdmission\`: call sites need no fork, and runner behavior is unchanged word for word.
 */
export interface AttemptAdmission {
  /** The admission ticket; absent when the request has no admission port (publish is not re-delivered then).*/
  readonly ticket?: ModelRequestAdmissionTicket;
  /** Returns the slot; idempotent (called both from finally and from "before the backoff sleep").*/
  release(): void;
}

const NO_ADMISSION: AttemptAdmission = { release() {} };

/**
 * The retry cooldown (ms) reported by the admission port; 0 when the port does not implement \`retryCooldownMs\` (queueing admission, no admission) or reports a non-positive, non-finite value.
 * Read only in a retry's backoff, never on the first request: the main agent's (observer) first request goes out immediately as usual.
 */
export function readAdmissionRetryCooldownMs(
  admission: ModelRequestAdmission | undefined,
  model: ModelRequestTarget,
): number {
  const value = admission?.retryCooldownMs?.({ model });
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Waits for admission. Tries the synchronous fast path \`tryAcquire\` first; only on a miss does it queue \`acquire\`, calling back \`onQueued\` / \`onAdmitted\` at both ends
 * (the runner emits \`model_request_queued\` / \`model_request_admitted\` from them). A port without a fast path cannot tell
 * "queued" from "admitted immediately", so it gets no callbacks. When \`signal\` aborts it rejects (with \`signal.reason\`, the same shape as \`sleep\`'s
 * abort error, classified as cancelled by the caller).
 */
export async function admitAttempt(input: {
  admission?: ModelRequestAdmission;
  model: ModelRequestTarget;
  signal?: AbortSignal;
  onQueued?: () => Promise<void>;
  onAdmitted?: (queuedMs: number) => Promise<void>;
}): Promise<AttemptAdmission> {
  if (input.admission === undefined) return NO_ADMISSION;
  const hasFastPath = typeof input.admission.tryAcquire === "function";
  let ticket = hasFastPath ? input.admission.tryAcquire!({ model: input.model }) : undefined;
  if (ticket === undefined) {
    const queuedAt = Date.now();
    if (hasFastPath) await input.onQueued?.();
    ticket = await input.admission.acquire({
      model: input.model,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (hasFastPath) await input.onAdmitted?.(Date.now() - queuedAt);
  }
  let released = false;
  return {
    ticket,
    release() {
      if (released) return;
      released = true;
      ticket.release();
    },
  };
}
