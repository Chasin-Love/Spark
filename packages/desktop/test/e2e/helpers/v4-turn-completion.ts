export interface V4TurnCompletionSnapshot {
  canStop: boolean;
  sessionId: string | null;
  timelineText: string;
}

/**
 * Judge whether a turn has finished its business projection.
 *
 * Bug root cause: after sending, the projection briefly keeps canStop=false before entering running,
 * so judging "no stop button" alone reads this pre-start idle frame as complete, racing later session switches and sends.
 */
export function isV4TurnCompleted(
  snapshot: V4TurnCompletionSnapshot,
  expectedAssistantReply: string,
) {
  return (
    snapshot.sessionId !== null &&
    snapshot.sessionId !== "draft" &&
    !snapshot.canStop &&
    snapshot.timelineText.includes(expectedAssistantReply)
  );
}
