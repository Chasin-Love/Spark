export type SkillScope = "workspace" | "user" | "plugin";

export interface SkillMetadata {
  slug?: string;
  version?: string;
  ownerId?: string;
  publishedAt?: number;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  body: string;
  path: string;
  /**
   * The original SKILL.md path hit in the discovery stage (not resolved through realpath).
   * For a symlink-imported skill, `path` is the target file after realpath, and only `sourcePath` points to the link itself under `~/.spark/skills/<name>`;
   * deletion must use it to remove only the link and leave the target untouched. For an ordinary skill it equals `path`.
   */
  sourcePath?: string;
  scope: SkillScope;
  enabled: boolean;
  /** The source plugin name for the plugin scope; empty for other scopes. */
  pluginName?: string;
  /** The full source plugin ID (name@marketplace) for the plugin scope; an old payload may omit it. */
  pluginId?: string;
  metadata?: SkillMetadata;
}

export interface SkillsCapability {
  userScopeAvailable: boolean;
  userScopeReason?: "desktop_only";
}

export type SkillDiagnosticSeverity = "warning" | "error";

/** Kept in sync with `SkillDiagnosticCode` of zcode-cli. When it changes, also change apps/spark-cli/packages/contracts/src/skills/index.ts. */
export type SkillDiagnosticCode =
  | "skill_root_not_found"
  | "skill_scan_failed"
  | "skill_read_failed"
  | "skill_missing_frontmatter"
  | "skill_invalid_frontmatter"
  | "skill_missing_name"
  | "skill_invalid_name"
  | "skill_missing_description"
  | "skill_description_too_long"
  | "skill_unknown_frontmatter"
  | "skill_duplicate_name"
  | "skill_too_large"
  | "skill_not_found";

export interface SkillDiagnostic {
  code: SkillDiagnosticCode;
  severity: SkillDiagnosticSeverity;
  message: string;
  path?: string;
  skillName?: string;
}

export interface SkillsListResult {
  skills: SkillSummary[];
  capability: SkillsCapability;
  diagnostics: SkillDiagnostic[];
}

export interface SkillsPromptContext {
  prompt: string;
  activatedSkillNames: string[];
}
