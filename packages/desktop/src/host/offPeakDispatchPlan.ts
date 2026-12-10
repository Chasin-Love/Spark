import { OffPeakPermanentDispatchError } from "@spark/services/node";

/**
 * The three off-peak dispatch branches:
 * - resume: conversation_id already backfilled = has run before; resume the same session and send the resume prompt;
 * - bound-first-run: created in-session with a bound session_id but not yet run; resume the bound session and send the task's original prompt
 *   (aligned with dispatchCronRun's targetTaskId path);
 * - init: form-created; create a dedicated session.
 */
export type OffPeakDispatchKind = "resume" | "bound-first-run" | "init";

export function resolveOffPeakDispatchKind(request: {
  conversationId?: string;
  sessionId?: string;
}): OffPeakDispatchKind {
  if (request.conversationId?.trim()) return "resume";
  if (request.sessionId?.trim()) return "bound-first-run";
  return "init";
}

/** The bound session was deleted by the user: retrying is pointless, permanent (otherwise it would back off until the ticket expires and re-take a number). */
export class OffPeakBoundSessionDeletedError extends OffPeakPermanentDispatchError {
  constructor(readonly sessionId: string) {
    super(`off-peak bound session was deleted: ${sessionId}`);
    this.name = "OffPeakBoundSessionDeletedError";
  }
}

/**
 * The bound session is running a user turn: transient, handed to the scheduler for backoff retry.
 * Must throw before writing the session mode - the CLI's session/send rejects with -32010,
 * but setMode has no active-turn check, so writing config first and then hitting busy would silently switch the user's session into the task's permission mode.
 */
export class OffPeakBoundSessionBusyError extends Error {
  constructor(readonly sessionId: string) {
    super(`off-peak bound session is busy: ${sessionId}`);
    this.name = "OffPeakBoundSessionBusyError";
  }
}

export function assertBoundSessionDispatchable(params: {
  sessionId: string;
  deleted: boolean;
  running: boolean;
}): void {
  if (params.deleted) throw new OffPeakBoundSessionDeletedError(params.sessionId);
  if (params.running) throw new OffPeakBoundSessionBusyError(params.sessionId);
}
