// ============================================================
// Saved workflows - the shared vocabulary of saved dwf definitions
// ============================================================
//
// This module declares **only** "what a saved workflow is": the legal shape of a name, where the file lands, argument declarations and
// metadata. Three tools (SaveWorkflow writes, ListSavedWorkflows reads, CreateWorkflow runs from the `saved`
// source) all take it as their contract, and the core-side store takes its schema here too - once the metadata shape evolves separately on the write and read
// sides, the symptom is "the workflow just saved does not list", and that is the hardest class of divergence for a single-side test to catch.

import { z } from "zod";

/**
 * The saved-file extension. `.dwf.ts` rather than `.ts`: editors highlight it as TypeScript (the frontmatter is a block comment,
 * syntactically legal), while the `.dwf` segment lets a scan tell it from project source without opening the file.
 */
export const SAVED_WORKFLOW_FILE_EXTENSION = ".dwf.ts";

/** The project-scope storage directory (relative to the session working directory). */
export const SAVED_WORKFLOW_PROJECT_DIR = ".spark/workflows";

/**
 * The drafts directory (relative to the session working directory). Script files the model edits in place between two submissions land here, a
 * sibling of `.spark/workflows/` (the user-saved definitions), machine-owned, shipping its own `.gitignore: *`.
 */
export const WORKFLOW_DRAFTS_DIR = ".spark/workflow-drafts";

/**
 * The global-scope storage directory (relative to the agent process home directory). The landing spot `~/.spark/workflows/<name>.dwf.ts`
 * - the same user root as the legacy Workflow tool, visible to all projects.
 */
export const SAVED_WORKFLOW_GLOBAL_DIR = ".spark/workflows";

/**
 * The legal shape of a name. The same pattern as the old `Workflow` tool parser (script-workflow-tool-port.ts) -
 * a name doubles as a file name, so slashes, `..` and whitespace are all disallowed: this regex **is** the path-traversal defense,
 * not a style preference.
 */
export const SAVED_WORKFLOW_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/u;

/** The name length cap. A file name must hold on every platform; 64 is far inside any PATH_MAX and descriptive enough. */
export const SAVED_WORKFLOW_MAX_NAME_CHARS = 64;

/**
 * The scope. Two tiers: `project` lands in the project `.spark/workflows/`, visible only inside that project; `global`
 * lands in `~/.spark/workflows/` (the agent process home), visible to all projects. A file scope is derived from the directory it sits in; the frontmatter does not store it.
 */
export const SAVED_WORKFLOW_SCOPES = ["project", "global"] as const;

export const SavedWorkflowScopeSchema = z.enum(SAVED_WORKFLOW_SCOPES);

export type SavedWorkflowScope = z.infer<typeof SavedWorkflowScopeSchema>;

/**
 * The shadowing fact: the other tier already holds a same-name definition. Computed at save time, for the confirmation window to show.
 * `hides_global`: this save is a project tier, and it will shadow the same-name global tier inside this project;
 * `hidden_by_project`: this save is a global tier, and a same-name project tier already in this project will shadow it.
 */
export const SAVED_WORKFLOW_SHADOWING = ["hides_global", "hidden_by_project"] as const;

export const SavedWorkflowShadowingSchema = z.enum(SAVED_WORKFLOW_SHADOWING);

export type SavedWorkflowShadowing = z.infer<typeof SavedWorkflowShadowingSchema>;

/**
 * The argument type vocabulary. Three primitives plus a `json` fallback: a primitive can be validated into "passed wrong"; `json` states explicitly
 * "anything accepted here", so "not validated" and "no validation" are two different things in the declaration, not the same hole.
 */
export const SAVED_WORKFLOW_ARG_TYPES = ["string", "number", "boolean", "json"] as const;

export const SavedWorkflowArgTypeSchema = z.enum(SAVED_WORKFLOW_ARG_TYPES);

export type SavedWorkflowArgType = z.infer<typeof SavedWorkflowArgTypeSchema>;

export const SavedWorkflowArgDeclarationSchema = z
  .object({
    type: SavedWorkflowArgTypeSchema.describe(
      'Value type. "json" accepts any JSON value without further checking.',
    ),
    description: z
      .string()
      .optional()
      .describe("What this argument means, for whoever calls the workflow later."),
    required: z
      .boolean()
      .optional()
      .describe("When true the workflow cannot run without this argument."),
    // `default` is deliberately unknown rather than a union discriminated by `type`: a default value type correctness is checked by
    // validateWorkflowArgs through the same validation as a passed-in value **after the default is applied** - one rule, not two.
    default: z.unknown().optional().describe("Value used when the caller omits this argument."),
  })
  .strict();

export type SavedWorkflowArgDeclaration = z.infer<typeof SavedWorkflowArgDeclarationSchema>;

export const SavedWorkflowArgsDeclarationSchema = z.record(
  z.string(),
  SavedWorkflowArgDeclarationSchema,
);

export type SavedWorkflowArgsDeclaration = z.infer<typeof SavedWorkflowArgsDeclarationSchema>;

/**
 * The metadata body in the frontmatter. `.strict()` makes "one misspelled key" a visible invalid line instead of
 * a silently dropped field - a saved file is one the user will hand-edit, and a typo must be pointable.
 */
export const SavedWorkflowMetaSchema = z
  .object({
    description: z.string().min(1),
    whenToUse: z.string().min(1).optional(),
    args: SavedWorkflowArgsDeclarationSchema.optional(),
  })
  .strict();

export type SavedWorkflowMeta = z.infer<typeof SavedWorkflowMetaSchema>;

/** One row in the list: metadata + landing spot, **without the script body** (enumerating is not reading). */
export const SavedWorkflowEntrySchema = z
  .object({
    name: z.string().min(1),
    description: z.string(),
    whenToUse: z.string().optional(),
    args: SavedWorkflowArgsDeclarationSchema.optional(),
    scope: SavedWorkflowScopeSchema,
    path: z.string().min(1),
  })
  .strict();

export type SavedWorkflowEntry = z.infer<typeof SavedWorkflowEntrySchema>;

/**
 * A file that exists but cannot be read out. The list **does not fail over one bad file**: when the user hand-breaks one frontmatter,
 * the other workflows must stay usable, and that bad file must be named - otherwise it simply vanishes.
 */
export const SavedWorkflowInvalidEntrySchema = z
  .object({
    path: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

export type SavedWorkflowInvalidEntry = z.infer<typeof SavedWorkflowInvalidEntrySchema>;

/** Whether a name is usable as a file name (i.e. whether it could point at a saved workflow). */
export function isValidSavedWorkflowName(name: string): boolean {
  if (name.length === 0 || name.length > SAVED_WORKFLOW_MAX_NAME_CHARS) return false;
  if (!SAVED_WORKFLOW_NAME_PATTERN.test(name)) return false;
  // `.` and `..` pass the character-set check above yet are directory entries, not names.
  return name.replaceAll(".", "").length > 0;
}
