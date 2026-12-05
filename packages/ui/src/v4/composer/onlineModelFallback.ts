import type { SessionConfigState, SessionModelTransition } from "@spark/shared/zcode-protocol-v4";

export interface ModelConfigProjectionObservation {
  sessionId: string;
  config: Pick<SessionConfigState, "provider" | "model" | "thought">;
}

/**
 * Only confirm that the online fallback of the current target Session has landed in the authoritative projection.
 *
 * The old implementation also produced a global string model preference, so Session facts contaminated the next Workspace Draft in reverse.
 * App Recent is now written as a structured ModelSelection only when an ordinary user Submission is accepted; selection is no longer persisted here.
 */
export function isOnlineModelFallbackAuthoritative(params: {
  targetSessionId: string | null;
  current: ModelConfigProjectionObservation | null;
  transition: SessionModelTransition;
  hasPendingExplicitIntent: boolean;
}): boolean {
  const { targetSessionId, current, transition, hasPendingExplicitIntent } = params;
  if (
    hasPendingExplicitIntent ||
    !targetSessionId ||
    !current ||
    current.sessionId !== targetSessionId ||
    !current.config.provider ||
    !current.config.model ||
    current.config.provider !== transition.to.provider ||
    current.config.model !== transition.to.model
  ) {
    return false;
  }
  return !(
    transition.from.provider === current.config.provider &&
    transition.from.model === current.config.model
  );
}
