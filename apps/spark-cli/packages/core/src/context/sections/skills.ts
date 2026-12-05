// ============================================================
// Skills list format (used by the skills_listing collector)
// ============================================================

import type { SkillMetadata } from "@spark/contracts";

export const DEFAULT_SKILL_METADATA_BUDGET = 20_000;
const MAX_DESCRIPTION_CHARS = 250;
const SKILLS_LISTING_HEADING = "The following skills are available for use with the Skill tool:";

/** The list announcement body: when the full format exceeds the budget, all lines this time degrade to name plus path. An incremental announcement uses the same rule.*/
export function buildSkillsContent(skills: readonly SkillMetadata[], budget: number): string {
  const lines = [SKILLS_LISTING_HEADING, ""];

  const sortedSkills = sortSkillsForListing(skills);
  const skillLines = sortedSkills.map((skill) => formatSkillLine(skill));
  const full = [...lines, ...skillLines].join("\n");
  if (full.length <= budget) {
    return full;
  }

  const namesOnly = sortedSkills.map(
    (skill) => `- ${skillDisplayName(skill)}${bareAliasSuffix(skill)} (file: ${skill.path})`,
  );
  return [...lines, ...namesOnly].join("\n");
}

/** The fixed order of the list: compared by display name.*/
export function sortSkillsForListing(skills: readonly SkillMetadata[]): SkillMetadata[] {
  return [...skills].sort((a, b) => skillDisplayName(a).localeCompare(skillDisplayName(b)));
}

/** One line of the full format; the fingerprint of an incremental announcement is computed from this line and is not affected by budget degradation.*/
export function formatSkillLine(
  skill: SkillMetadata,
  maxDescriptionChars = MAX_DESCRIPTION_CHARS,
): string {
  const description = skill.whenToUse
    ? `${skill.description} - ${skill.whenToUse}`
    : skill.description;
  const trimmed =
    description.length > maxDescriptionChars
      ? `${description.slice(0, maxDescriptionChars - 1)}...`
      : description;
  return `- ${skillDisplayName(skill)}: ${trimmed}${bareAliasSuffix(skill)} (file: ${skill.path})`;
}

export function skillDisplayName(skill: SkillMetadata): string {
  return skill.qualifiedName ?? skill.name;
}

function bareAliasSuffix(skill: SkillMetadata): string {
  return skill.qualifiedName && skill.qualifiedName !== skill.name
    ? ` (also loadable as ${skill.name})`
    : "";
}
