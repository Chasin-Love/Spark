import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { ContextBuildResult } from "../deps.js";

// The context prefix contains only the system message; instruction files, Skills, Git etc. are now announced by the pre-request dynamic announcements.
export function buildContextHistoryEntries(
  contextResult: ContextBuildResult,
): RuntimeMessageEntry[] {
  return contextResult.systemMessages.map((message): RuntimeMessageEntry => ({ message }));
}
