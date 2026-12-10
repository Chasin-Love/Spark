import type { SessionId, SessionInfo } from "@spark/contracts";
import type { BackgroundBashOutputResult } from "@spark/shared";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/** Queries existing executors only; never restores a runtime just to view output. */
export async function readBackgroundBashOutputFromOwner(
  context: ZCodeProtocolAgentServerContext,
  sessionId: string,
  workId: string,
): Promise<BackgroundBashOutputResult> {
  const visited = new Set<string>();
  let current: string | undefined = sessionId;
  while (current && !visited.has(current)) {
    visited.add(current);
    const live = context.sessions.get(current);
    if (live) {
      // A cold-restored child record may use the new adapter while the old task still lives among the ancestors; being alive must not equal holding the task.
      // Always validate attribution with the original sessionId; continue only when the task does not exist, and return read failures or missing capabilities verbatim.
      const result = await live.app.readBackgroundBashOutput(workId, sessionId);
      if (result.kind !== "unavailable") return result;
    }
    const stored: SessionInfo | null | undefined = await context.deps.sessionStore?.getSession(
      current as SessionId,
    );
    current = stored?.parentID ? String(stored.parentID) : undefined;
  }
  return { kind: "unavailable", workId };
}
