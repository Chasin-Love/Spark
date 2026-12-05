import type { MessageWithParts, SessionEvent, SessionInfo } from "@spark/contracts";
import { projectActiveSessionMessages } from "./index.js";

/** The reader first takes persisted messages, session rows and rewind events, then projects the active branch. */
export function readActiveBranchExample(
  messages: MessageWithParts[],
  session: SessionInfo | null,
  rewindEvents: SessionEvent[],
): MessageWithParts[] {
  return projectActiveSessionMessages(messages, session, rewindEvents);
}
