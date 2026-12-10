// ============================================================
// Saved workflows - frontmatter codec
// ============================================================
//
// File shape:
//
//     /* forge-workflow
//     description: ...
//     args:
//       pr: { type: string, required: true }
//     */
//     <plain dwf script>
//
// Why a **block comment** instead of Markdown-style `---` fences: the saved file's extension is `.dwf.ts`,
// and the user will open it in an editor, perhaps hand-edit it directly. A block comment keeps the whole file legal TypeScript, so highlighting,
// bracket matching and formatting all work as usual; `---` would turn the file's first line into a syntax error.
//
// The body uses YAML, not JSON: `yaml` is already a direct dependency of @spark/core (no new dependency), and hand-editing
// a stretch of YAML forgives far more than hand-editing JSON with its quotes and commas - this file's reader is a human.

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { SavedWorkflowMetaSchema, type SavedWorkflowMeta } from "@spark/contracts";

/** frontmatter's opening marker. Must be the file's first non-whitespace content. */
export const SAVED_WORKFLOW_SENTINEL = "/* forge-workflow";

/** frontmatter's closing marker: a line holding only the block comment's terminator. */
const SAVED_WORKFLOW_TERMINATOR = "*/";

export type SavedWorkflowParseErrorReason =
  | "missing_frontmatter"
  | "unterminated_frontmatter"
  | "invalid_yaml"
  | "invalid_metadata";

export type SavedWorkflowParseResult =
  | {
      ok: true;
      meta: SavedWorkflowMeta;
      script: string;
      /**
       * How many lines precede the body (leading blank lines + start marker + YAML + terminator line). When diagnostics report by **file line**
       * this is added: `fileLine = bodyLine + bodyLineOffset`. Compilation looks at the stretch after the terminator line, so the two line-number systems necessarily differ by
       * this constant; letting every call site count it itself is the standard birthplace of "diagnostic line numbers don't match the file" bugs.
       */
      bodyLineOffset: number;
    }
  | { ok: false; reason: SavedWorkflowParseErrorReason; detail: string };

/**
 * Metadata + script -> file body.
 *
 * The script sits **byte for byte** after the terminator line: saving and reading back must yield the copy the author wrote, or the run's script hash
 * would not match what the user sees in the editor (resume's comparison baseline is exactly the script text).
 */
export function serializeSavedWorkflow(meta: SavedWorkflowMeta, script: string): string {
  // Fixed key order (description -> whenToUse -> args) rather than the object literal's insertion order: saving twice must yield
  // a byte-identical file, or every SaveWorkflow mints a meaningless diff in git.
  const body: Record<string, unknown> = { description: meta.description };
  if (meta.whenToUse !== undefined) body.whenToUse = meta.whenToUse;
  if (meta.args !== undefined) body.args = meta.args;

  // stringify comes with a trailing newline, so the terminator line follows it directly.
  return `${SAVED_WORKFLOW_SENTINEL}\n${stringifyYaml(body)}${SAVED_WORKFLOW_TERMINATOR}\n${script}`;
}

/**
 * File body -> metadata + script.
 *
 * The four failures each get their own name, because each advises the user differently: no frontmatter is "this is not a saved
 * workflow", unclosed is "you deleted a line", bad YAML is "the indentation is wrong", schema failure is "a field name is mistyped".
 * One blanket "parse error" helps in none of the three cases.
 */
export function parseSavedWorkflow(source: string): SavedWorkflowParseResult {
  const lines = source.split("\n");

  let start = 0;
  while (start < lines.length && lines[start]!.trim() === "") start += 1;
  if (start >= lines.length || lines[start]!.trim() !== SAVED_WORKFLOW_SENTINEL) {
    return {
      ok: false,
      reason: "missing_frontmatter",
      detail: `file does not start with the \`${SAVED_WORKFLOW_SENTINEL}\` metadata block`,
    };
  }

  let end = start + 1;
  while (end < lines.length && lines[end]!.trim() !== SAVED_WORKFLOW_TERMINATOR) end += 1;
  if (end >= lines.length) {
    return {
      ok: false,
      reason: "unterminated_frontmatter",
      detail: `metadata block is never closed with \`${SAVED_WORKFLOW_TERMINATOR}\``,
    };
  }

  const bodyText = lines.slice(start + 1, end).join("\n");
  // Everything after the terminator line is the script, kept as-is (a file whose last line has no newline works too: slice yields an empty array).
  const script = lines.slice(end + 1).join("\n");

  let body: unknown;
  try {
    body = parseYaml(bodyText);
  } catch (error) {
    return {
      ok: false,
      reason: "invalid_yaml",
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  const parsed = SavedWorkflowMetaSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "invalid_metadata",
      detail: parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; "),
    };
  }

  // The body starts on the line after the terminator line, so exactly `end + 1` lines precede it.
  return { ok: true, meta: parsed.data, script, bodyLineOffset: end + 1 };
}
