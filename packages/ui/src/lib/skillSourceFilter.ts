import type { SparkProvider } from "@spark/shared";

type SkillSourceType = "glm" | "unknown";

export function resolveSkillSourceType(skillPath: string): SkillSourceType {
  const normalized = skillPath.replaceAll("\\", "/").toLowerCase();
  if (normalized.includes("/.spark/skills/")) {
    return "glm";
  }
  if (normalized.includes("/.spark/cli/plugins/cache/")) {
    return "glm";
  }
  return "unknown";
}

const SKILL_ID_PROVIDER_RE = /^glm:/;

function isZcodeSkill(skill: { id?: string; path: string; scope?: string }): boolean {
  return (
    // A plugin skill's real path is under the CLI plugin cache, not `.spark/skills`.
    // The service layer already marks the source with scope, and the frontend filter must let it through, otherwise the `/` and `$` panels would miss plugin skills.
    skill.scope === "plugin" ||
    (typeof skill.id === "string" && SKILL_ID_PROVIDER_RE.test(skill.id)) ||
    resolveSkillSourceType(skill.path) === "glm"
  );
}

export function filterSkillsForProvider<T extends { path: string; id?: string; scope?: string }>(
  skills: T[],
  _legacyProvider: SparkProvider,
): T[] {
  return skills.filter(isZcodeSkill);
}
