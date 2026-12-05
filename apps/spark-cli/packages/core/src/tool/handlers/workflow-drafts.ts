// ============================================================
// Writes to the Workflow draft directory.
// ============================================================
// Every script a tool accepts must have a home on disk; that file is the **handle** between the model's two submissions: diagnostics give
// file line numbers, the next submission needs only `path`, and changing one line does not mean streaming a twenty-thousand-token script again. Inline text is thus
// only a gate - the moment `CreateWorkflow` / `AmendWorkflow` / hub direct launch receives a script not from a file, one is written
// here.
//
// Destination `<cwd>/.spark/workflow-drafts/`, level with `.spark/workflows/` (user-saved definitions) and
// `.spark/workflow-runs/` (each run's compile entry). The directory carries its own `.gitignore: *`, written byte-identically to
// dynamic-workflow-runtime/src/child-entry-file.ts (whose comment records the ruling): written once only when absent,
// left alone once the user has changed it, and the project's own `.gitignore` untouched, not one character.
//
// **Best-effort**: failing to write (read-only checkout, `.spark` being a regular file, disk full) does not fail the call; it returns
// `undefined`, and the model reads the old "fix the script and resubmit inline" line. Deliberately **no** fallback to a temp directory - a
// draft the user cannot find in the project is not worth a path.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  SAVED_WORKFLOW_FILE_EXTENSION,
  WORKFLOW_DRAFTS_DIR,
  createWorkflowPhaseNames,
  type CreateWorkflowCausalityGraph,
} from "@spark/contracts";

/**
 * Characters a draft filename does **not** keep: everything outside Unicode letters / digits and `_ . -`.
 *
 * Deliberately different from a saved definition's name (pure ASCII): a saved name serves as a CLI argument and URL fragment; a draft name only needs to
 * exist on three platforms' filesystems and let a human and the model tell which workflow it is - and in the field, run names and phase names
 * are almost all Chinese (measured: the ASCII version squeezed every draft into `workflow-N`, leaving two entirely different
 * workflows indistinguishable in the directory). What gets dropped outside the alphabet is exactly the path separators and Windows' reserved characters
 * (`/ \ : * ? " < > |`), whitespace and control characters - path traversal remains impossible.
 */
const WORKFLOW_DRAFT_SLUG_DROP_PATTERN = /[^\p{L}\p{N}_.-]/gu;

/** Whitespace collapses into one `-`: `PR review #12` -> `PR-review-12`, more recognizable than a cramped `PRreview12`. */
const WORKFLOW_DRAFT_WHITESPACE_PATTERN = /\s+/gu;

/** The filename length cap, the same number as `SAVED_WORKFLOW_MAX_NAME_CHARS`, for the same reason (each platform's PATH_MAX). */
const WORKFLOW_DRAFT_MAX_SLUG_CHARS = 64;

/**
 * The fallback when not one usable character survives (Chinese names are the most common case).
 */
export const WORKFLOW_DRAFT_FALLBACK_SLUG = "workflow";

/**
 * The suffix ceiling on name collisions. Hitting it this many times can only mean someone is flooding submissions with one name; giving up the draft (returning
 * `undefined`) beats an infinite loop - a draft is a convenience, not a link in correctness.
 */
const WORKFLOW_DRAFT_MAX_ATTEMPTS = 1_000;

export interface WriteWorkflowDraftInput {
  /**
   * The session working directory; drafts land under its `.spark/workflow-drafts/`. Absent means the host has no working-directory concept
   * (a port stub / no session context) - nowhere to write then, synonymous with a write failure.
   */
  cwd: string | undefined;
  /** The run's display name, used to mint the filename. */
  name: string;
  /** The bytes to write, verbatim (a saved source includes the metadata block). */
  source: string;
}

/**
 * Writes a draft, returning its absolute path; returns `undefined` when it cannot (never throws).
 *
 * **Every inline submission mints a new file**, including one that should have gone through `path`: a draft is never overwritten behind the model's back,
 * or a slip-of-hand duplicate submission would erase the copy the user is editing. Same-name collisions roll on `-2`, `-3`..., and land
 * with `wx` (exclusive create) - two concurrent submissions thus cannot fall into one file, the way a "stat-then-write" approach can.
 */
export async function writeWorkflowDraft(
  input: WriteWorkflowDraftInput,
): Promise<{ path: string } | undefined> {
  if (input.cwd === undefined || input.cwd === "") return undefined;
  try {
    const dir = path.join(input.cwd, WORKFLOW_DRAFTS_DIR);
    await mkdir(dir, { recursive: true });
    await writeDraftGitignore(dir);
    const slug = workflowDraftSlug(input.name);
    for (let attempt = 1; attempt <= WORKFLOW_DRAFT_MAX_ATTEMPTS; attempt += 1) {
      const fileName = `${attempt === 1 ? slug : `${slug}-${attempt}`}${SAVED_WORKFLOW_FILE_EXTENSION}`;
      const filePath = path.join(dir, fileName);
      try {
        // `wx`: an existing file reports EEXIST, so "picking a name" and "claiming a name" are one atomic act.
        await writeFile(filePath, input.source, { encoding: "utf8", flag: "wx" });
        return { path: filePath };
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    return undefined;
  } catch {
    // Best-effort: directory unwritable, `.spark` is a file, disk full... all count as "no draft this time". The caller accordingly
    // falls back to the old copy, and the tool call itself completes as usual.
    return undefined;
  }
}

/**
 * What a draft should be called: the model-given `name` wins; without it, the first `phase("...")` literal in the script - a phase is something every
 * script must write, written in the user's language for the user (`CreateWorkflow`'s Phases rule), so it is
 * the most name-like thing when there is no name; only with no phase at all does it fall to the fallback word.
 *
 * Deliberately not the run-label fallback (the script's first line): in the field that line is mostly a comment banner like `// ==== result type ====`.
 */
export function resolveWorkflowDraftName(
  name: string | undefined,
  graph: Pick<CreateWorkflowCausalityGraph, "phases"> | undefined,
): string {
  if (name !== undefined && name.trim() !== "") return name;
  return createWorkflowPhaseNames(graph)?.[0] ?? WORKFLOW_DRAFT_FALLBACK_SLUG;
}

/**
 * Name -> filename stem. Whitespace collapses to `-`; everything outside the alphabet (Unicode letters / digits / `_ . -`) is dropped,
 * truncated to the cap (by code points, not UTF-16 units, so no character is cut into half a surrogate pair); with nothing left, or only dots
 * (`.` / `..` are directory entries, not filenames), the fallback word is used.
 */
export function workflowDraftSlug(name: string): string {
  const reduced = Array.from(
    name
      .trim()
      .replace(WORKFLOW_DRAFT_WHITESPACE_PATTERN, "-")
      .replace(WORKFLOW_DRAFT_SLUG_DROP_PATTERN, ""),
  )
    .slice(0, WORKFLOW_DRAFT_MAX_SLUG_CHARS)
    .join("")
    .replace(/^[.-]+|[.-]+$/gu, "");
  if (reduced === "" || /^\.+$/u.test(reduced)) return WORKFLOW_DRAFT_FALLBACK_SLUG;
  return reduced;
}

/** The `.gitignore` inside the draft directory, written once only when absent (left alone once the user changed it). */
async function writeDraftGitignore(dir: string): Promise<void> {
  try {
    await writeFile(path.join(dir, ".gitignore"), "*\n", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}
