import { createHash } from "node:crypto";
import type { SkillLoadOutcome } from "@spark/contracts";
import type { SkillsListingDelta } from "./listing-metadata.js";
import type { RuntimeAttachmentEntry, RuntimeMessageEntry } from "../agent/message-history.js";
import {
  buildSkillsContent,
  DEFAULT_SKILL_METADATA_BUDGET,
  formatSkillLine,
  skillDisplayName,
  sortSkillsForListing,
} from "../context/sections/skills.js";

const SKILL_TOOL_NAME = "Skill";
const FINGERPRINT_LENGTH = 16;

/**
 * The skill list is append-only incremental (docs/skills-live-catalog.md): replay the announced whole-line fingerprints from the effective history,
 * and lines in the current directory whose fingerprints were never announced enter this announcement. Deletions are not notified; a content change produces a new fingerprint and is re-sent under the same header.
 * Before the fix the list was sent only once and a cold restore rewrote it in place from the current directory, so an open session could not see new skills, and the rewrite also invalidated the prompt cache.
 */
export function collectSkillsListingAttachment(input: {
  outcome: SkillLoadOutcome | undefined;
  entries: readonly RuntimeMessageEntry[];
  tools: readonly { name: string }[];
  metadataBudget?: number;
}): RuntimeAttachmentEntry | undefined {
  if (!input.outcome || input.outcome.skills.length === 0) return undefined;
  if (!input.tools.some((tool) => tool.name === SKILL_TOOL_NAME)) return undefined;
  const announced = new Set<string>();
  for (const entry of input.entries) {
    if (entry.kind !== "attachment" || entry.metadata.source !== "skills_listing") continue;
    // The delta is validated and copied at the write and recovery boundaries; an old record without a delta is not counted, and a full list is supplied once after the upgrade.
    for (const fingerprint of entry.metadata.skillsListingDelta?.fingerprints ?? [])
      announced.add(fingerprint);
  }
  const pending = sortSkillsForListing(input.outcome.skills)
    .map((skill) => ({ skill, fingerprint: fingerprintOf(formatSkillLine(skill)) }))
    .filter(({ fingerprint }) => !announced.has(fingerprint));
  if (pending.length === 0) return undefined;
  // Recovery requires unique fingerprints; when two lines are identical it is announced only once, otherwise this record would be judged illegal on recovery and re-sent repeatedly.
  const batch = [...new Map(pending.map((item) => [item.fingerprint, item])).values()];
  const delta: SkillsListingDelta = {
    names: batch.map(({ skill }) => skillDisplayName(skill)),
    fingerprints: batch.map(({ fingerprint }) => fingerprint),
  };
  return {
    kind: "attachment",
    content: buildSkillsContent(
      batch.map(({ skill }) => skill),
      input.metadataBudget ?? DEFAULT_SKILL_METADATA_BUDGET,
    ),
    metadata: { source: "skills_listing", skillsListingDelta: delta },
  };
}

function fingerprintOf(line: string): string {
  return createHash("sha256").update(line).digest("hex").slice(0, FINGERPRINT_LENGTH);
}
