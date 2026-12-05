/**
 * Standard call example of skill-live-catalog: during ordinary input preparation, collect one increment from the current snapshot and the effective history.
 */
import type { SkillLoadOutcome } from "@spark/contracts";
import type { RuntimeMessageEntry } from "../agent/message-history.js";
import { collectSkillsListingAttachment } from "./listing.js";

export function exampleSkillLiveCatalog(
  catalog: SkillLoadOutcome,
  history: readonly RuntimeMessageEntry[],
  tools: readonly { name: string }[],
) {
  // Returns undefined when there are no new lines; when there are, the caller persists first and then commits to history.
  return collectSkillsListingAttachment({ outcome: catalog, entries: history, tools });
}
