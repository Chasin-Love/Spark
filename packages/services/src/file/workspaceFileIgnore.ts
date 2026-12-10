import { access, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import ignoreFactory from "ignore";
import type { Ignore } from "ignore";
import type { ServiceLogger } from "../logger/serviceLogger.js";

/**
 * The single source of truth for workspace file search ignoring.
 *
 * `.sparkignore` (workspace root, gitignore syntax) is the only rule file of the search index
 * (a pre-rename `.zcodeignore` is still read when `.sparkignore` does not exist):
 * auto-creation is temporarily disabled: when the file does not exist, only the root `.gitignore` + default exclusion rules are used in memory;
 * later `.gitignore` changes no longer affect search, and users edit through the settings page or "re-sync from .gitignore".
 *
 * Rule parsing is delegated to the `ignore` npm package (gitignore spec 2.22 reference implementation, the same one ESLint uses):
 * later declarations override, `!` negation (including git's native constraint that a child file cannot be restored after its parent directory is excluded), anchored/basename,
 * `**` across levels, directory suffix `/`, character classes and escapes. Hand-writing a gitignore parser in this repository is forbidden.
 */

export const WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME = ".sparkignore";
/** Old name from before the rename. An existing file with this name is still read and updated in place. */
export const LEGACY_WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME = ".zcodeignore";

/** New name first, old name second. With neither file present, the new name. */
export async function resolveWorkspaceFileSearchIgnorePath(rootPath: string): Promise<string> {
  const current = resolve(rootPath, WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME);
  try {
    await access(current);
    return current;
  } catch {
    // fall through to the old name
  }
  const legacy = resolve(rootPath, LEGACY_WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME);
  try {
    await access(legacy);
    return legacy;
  } catch {
    return current;
  }
}
const GITIGNORE_FILE_NAME = ".gitignore";

type WorkspaceFileIgnoreLogger = Pick<ServiceLogger, "info" | "warn">;

export type WorkspaceFileSearchIgnoreRulesSource =
  | "file"
  | "template"
  | "created-from-gitignore"
  | "created-from-template"
  | "fallback-gitignore"
  | "fallback-builtin";

export interface WorkspaceFileSearchIgnoreRules {
  matcher: Ignore;
  source: WorkspaceFileSearchIgnoreRulesSource;
}

export interface WorkspaceFileSearchIgnoreContent {
  content: string;
  /** file: the ignore file already exists; template: not yet created, content is a preview of the initial content that will be written after saving. */
  source: "file" | "template";
}

/**
 * Built-in exclusion rules of the default template: inherit the retired part of the old defaultWorkspaceFileSearchFilter directory blacklist,
 * ensuring a workspace created from scratch behaves the same as the old default (node_modules/.git and the like are still pruned).
 * Prefix wildcards are expressed in gitignore syntax (cmake-build-* and so on), equivalent to the old SKIPPED_DIRECTORY_PREFIXES.
 */
const BUILTIN_IGNORE_LINES = [
  ".git/",
  ".hg/",
  ".svn/",
  "node_modules/",
  "bower_components/",
  "jspm_packages/",
  "__pycache__/",
  "site-packages/",
  "venv/",
  "coverage/",
  "htmlcov/",
  "lcov-report/",
  "cmakefiles/",
  "cmake-build-*/",
  "bazel-*/",
  "pods/",
  "deriveddata/",
  "storybook-static/",
  "playwright-report/",
  "test-results/",
  "allure-results/",
  "allure-report/",
  "cdk.out/",
  "*.egg-info/",
  "*.dist-info/",
  "eggs/",
  "pip-wheel-metadata/",
  "wheels/",
];

const TEMPLATE_HEADER = [
  "# Spark workspace file search ignore rules (.sparkignore)",
  "# Same syntax as .gitignore. It only affects Spark's @ file candidates / Command Center / file tree search,",
  "# and does not affect file tree browsing, uploads or agent file access.",
  "# Editing .gitignore does not sync into this file automatically. Use \"Sync from .gitignore\" in Settings.",
  "",
];

/**
 * Section markers (matched exactly by line; deleting a marker degrades the corresponding button to a full rebuild):
 * "Sync from .gitignore" rewrites only the content above the SYNC marker;
 * "Restore default rules" rewrites only the default exclusion section between the two markers;
 * the custom rules area below the DEFAULTS marker is never changed by any button.
 */
export const WORKSPACE_FILE_SEARCH_IGNORE_SYNC_MARKER =
  "# ===== ↑ Everything above is synced from .gitignore (\"Sync from .gitignore\" only rewrites the part above) =====";
export const WORKSPACE_FILE_SEARCH_IGNORE_DEFAULTS_MARKER =
  "# ----- ↑ Everything above is the Spark default exclusion rules (write custom rules below this line, they are not changed by sync or restore) -----";

const CUSTOM_SECTION_HINT = "# Write custom rules below (you can delete this hint line)";

function buildBuiltinDefaultsSection(gitignoreContent: string | null): string {
  // Dedup when creating/restoring defaults: rules already declared in the gitignore section are not written again in the defaults section,
  // ensuring each rule appears at most once in the file; the user deleting one place fully opens it, with no
  // confusion of "deleted node_modules/ from the defaults section but the gitignore copy section still hides one".
  // Duplicate detection is conservative: lines equal after trim, or ignoring a single trailing '/' difference (node_modules covers node_modules/);
  // differing forms such as anchored (/node_modules/) are not considered duplicates; better to duplicate than to miss a rule.
  if (gitignoreContent === null) {
    return BUILTIN_IGNORE_LINES.join("\n");
  }
  const declared = new Set<string>();
  for (const rawLine of gitignoreContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) {
      continue;
    }
    declared.add(line);
    declared.add(line.replace(/\/$/, ""));
  }
  const deduped = BUILTIN_IGNORE_LINES.filter((line) => {
    const bare = line.replace(/\/$/, "");
    return !declared.has(line) && !declared.has(bare);
  });
  return deduped.join("\n");
}

/**
 * Builds the initial `.sparkignore` content: a copy of the .gitignore rules + a two-marker partition (default exclusion section / custom area).
 * Appending the defaults section is a behavior-compatibility requirement: for repos whose .gitignore does not declare directories like node_modules, a strict copy only
 * would let dependency directories be scanned wholesale (bringing back the full-repo scan performance problem); the defaults section goes with the file
 * to the user for editing, and deleting it opens it up, preserving the promise of "single source of truth, no code-level union".
 * Before writing the defaults section, the gitignore section is rule-deduplicated first (see buildBuiltinDefaultsSection).
 */
export function buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent: string | null): string {
  const gitignoreSection =
    gitignoreContent !== null && gitignoreContent.trim().length > 0
      ? gitignoreContent.endsWith("\n")
        ? gitignoreContent
        : `${gitignoreContent}\n`
      : `${TEMPLATE_HEADER.join("\n")}\n`;
  return [
    gitignoreSection,
    WORKSPACE_FILE_SEARCH_IGNORE_SYNC_MARKER,
    buildBuiltinDefaultsSection(gitignoreContent),
    WORKSPACE_FILE_SEARCH_IGNORE_DEFAULTS_MARKER,
    CUSTOM_SECTION_HINT,
    "",
  ].join("\n");
}

interface SplitWorkspaceFileSearchIgnoreSections {
  gitignoreSection: string;
  defaultsSection: string;
  customSection: string;
}

/** Splits the file by the two markers; if either marker is missing (old format/user deleted), returns null and the caller degrades to a full rebuild. */
function splitWorkspaceFileSearchIgnoreSections(
  content: string,
): SplitWorkspaceFileSearchIgnoreSections | null {
  const lines = content.split(/\r?\n/);
  const syncIndex = lines.findIndex(
    (line) => line.trim() === WORKSPACE_FILE_SEARCH_IGNORE_SYNC_MARKER,
  );
  const defaultsIndex = lines.findIndex(
    (line) => line.trim() === WORKSPACE_FILE_SEARCH_IGNORE_DEFAULTS_MARKER,
  );
  if (syncIndex === -1 || defaultsIndex === -1 || defaultsIndex <= syncIndex) {
    return null;
  }
  return {
    gitignoreSection: lines.slice(0, syncIndex).join("\n"),
    defaultsSection: lines.slice(syncIndex + 1, defaultsIndex).join("\n").trim(),
    customSection: lines.slice(defaultsIndex + 1).join("\n").replace(/^\n+/, ""),
  };
}

/**
 * "Sync from .gitignore": rewrites only the content above the SYNC marker to the current .gitignore,
 * the default exclusion section and custom area are kept as is (the user's edits to the defaults section are unaffected).
 * When markers are missing, degrades to a full rebuild of the initial content (the partitions cannot be located structurally).
 */
export function syncWorkspaceFileSearchIgnoreFromGitignore(
  currentContent: string,
  gitignoreContent: string | null,
): string {
  const sections = splitWorkspaceFileSearchIgnoreSections(currentContent);
  if (!sections) {
    return buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent);
  }
  const gitignoreSection =
    gitignoreContent !== null && gitignoreContent.trim().length > 0
      ? gitignoreContent.endsWith("\n")
        ? gitignoreContent
        : `${gitignoreContent}\n`
      : `${TEMPLATE_HEADER.join("\n")}\n`;
  return [
    gitignoreSection,
    WORKSPACE_FILE_SEARCH_IGNORE_SYNC_MARKER,
    sections.defaultsSection,
    WORKSPACE_FILE_SEARCH_IGNORE_DEFAULTS_MARKER,
    sections.customSection,
  ]
    .join("\n")
    .replace(/\n+$/, "\n");
}

/**
 * "Restore default rules": resets only the default exclusion section to the built-in list, the gitignore section and custom area are kept as is.
 * When markers are missing, degrades to a full rebuild of the initial content.
 */
export function resetWorkspaceFileSearchIgnoreDefaults(
  currentContent: string,
  gitignoreContent: string | null,
): string {
  const sections = splitWorkspaceFileSearchIgnoreSections(currentContent);
  if (!sections) {
    return buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent);
  }
  // Restoring defaults recomputes with dedup against the current gitignore section rules: lines already declared in gitignore are not written back to the defaults section;
  // if the user once deleted node_modules and the like from .gitignore, on restore the defaults section adds them back (fallback regression).
  return [
    sections.gitignoreSection,
    WORKSPACE_FILE_SEARCH_IGNORE_SYNC_MARKER,
    buildBuiltinDefaultsSection(sections.gitignoreSection),
    WORKSPACE_FILE_SEARCH_IGNORE_DEFAULTS_MARKER,
    sections.customSection,
  ]
    .join("\n")
    .replace(/\n+$/, "\n");
}

// The ignore package's index.d.ts resolves the default import under nodenext to the module namespace (no call signature),
// while at runtime default is exactly the factory function itself (verified via Node ESM interop). Here we explicitly narrow it back to the factory signature.
const createIgnoreMatcher: () => Ignore = ignoreFactory as unknown as () => Ignore;

function buildIgnoreMatcher(content: string): Ignore {
  return createIgnoreMatcher().add(content);
}

function isNotFoundError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "ENOENT";
}

async function readOptionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * Atomic write: write a temp file inside the target directory (flush + close) then rename to replace, following
 * the pattern in workspace-hook-mutation.ts, ensuring Runtime/the settings page never observes a half-written rule file.
 */
async function atomicWriteIgnoreFile(path: string, content: string): Promise<void> {
  const directory = dirname(path);
  const tempPath = resolve(
    directory,
    `.${basename(path)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tempPath, "wx", 0o644);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, path);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Load the `.sparkignore` rules before scanning; auto-creation is temporarily commented out:
 * file does not exist -> use .gitignore + default exclusion rules in memory, not written to disk;
 * read failure (permissions etc.) -> use .gitignore content in memory -> if that fails too, use the built-in default rules.
 * Any degradation warns only once, and never lets the @ panel scan fail because the rule file is unavailable.
 */
export async function loadWorkspaceFileSearchIgnoreRules(
  rootPath: string,
  logger?: WorkspaceFileIgnoreLogger,
): Promise<WorkspaceFileSearchIgnoreRules> {
  const ignorePath = await resolveWorkspaceFileSearchIgnorePath(rootPath);

  const degradeToInMemory = async (
    reason: string,
    error: unknown,
  ): Promise<WorkspaceFileSearchIgnoreRules> => {
    const gitignoreContent = await readOptionalFile(resolve(rootPath, GITIGNORE_FILE_NAME)).catch(
      () => null,
    );
    if (gitignoreContent !== null) {
      logger?.warn(
        undefined,
        `[workspace-file-ignore] ${reason}, degrading to using the .gitignore rules at runtime`,
        error,
      );
      return {
        matcher: buildIgnoreMatcher(gitignoreContent),
        source: "fallback-gitignore",
      };
    }
    logger?.warn(
      undefined,
      `[workspace-file-ignore] ${reason}, degrading to the built-in default ignore rules`,
      error,
    );
    const template = buildWorkspaceFileSearchIgnoreTemplate(null);
    return {
      matcher: buildIgnoreMatcher(template),
      source: "fallback-builtin",
    };
  };

  let existing: string | null;
  try {
    existing = await readOptionalFile(ignorePath);
  } catch (error) {
    return degradeToInMemory(`Failed to read ${WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME}`, error);
  }
  if (existing !== null) {
    return { matcher: buildIgnoreMatcher(existing), source: "file" };
  }

  const gitignoreContent = await readOptionalFile(
    resolve(rootPath, GITIGNORE_FILE_NAME),
  ).catch(() => null);
  const initialContent = buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent);
  // The management entry is temporarily hidden, but the auto-creation logic would still write files into the user's project, so it is commented out for now.
  // The original creation and logging logic is kept, so it can be re-enabled when the entry is restored; for now rules are used only in memory.
  /*
  try {
    await atomicWriteIgnoreFile(ignorePath, initialContent);
  } catch (error) {
    // A creation failure does not affect scanning: the initial content is deterministically known, so it is executed in memory directly from the initial content,
    // the source marker keeps the initial content's source (.gitignore copy / built-in template) to express the fail-open degradation.
    logger?.warn(
      undefined,
      `[workspace-file-ignore] failed to create ${WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME}; falling back to runtime use of ${
        gitignoreContent !== null ? ".gitignore" : "built-in default"
      } rules`,
      error,
    );
    return {
      matcher: buildIgnoreMatcher(initialContent),
      source: gitignoreContent !== null ? "fallback-gitignore" : "fallback-builtin",
    };
  }
  logger?.info(
    undefined,
    `[workspace-file-ignore] created ${WORKSPACE_FILE_SEARCH_IGNORE_FILE_NAME} (source: ${
      gitignoreContent !== null ? ".gitignore copy" : "default template"
    })`,
  );
  */
  return {
    matcher: buildIgnoreMatcher(initialContent),
    // source: gitignoreContent !== null ? "created-from-gitignore" : "created-from-template",
    source: "template",
  };
}

/**
 * Determines whether a relative path is ignored. Directories must pass a path with a trailing slash (gitignore dirOnly rules match only directories),
 * relativePath is guaranteed by the caller to use posix separators (already converted by fileService's normalizeRelativePath).
 */
export function isWorkspaceFileSearchPathIgnored(
  rules: WorkspaceFileSearchIgnoreRules,
  relativePath: string,
  type: "file" | "directory",
): boolean {
  return type === "directory"
    ? rules.matcher.ignores(`${relativePath}/`)
    : rules.matcher.ignores(relativePath);
}

/** Settings page read: when the file does not exist returns a preview of the initial content (source: template), not written to disk. */
export async function readWorkspaceFileSearchIgnore(
  rootPath: string,
): Promise<WorkspaceFileSearchIgnoreContent> {
  const ignorePath = await resolveWorkspaceFileSearchIgnorePath(rootPath);
  const existing = await readOptionalFile(ignorePath);
  if (existing !== null) {
    return { content: existing, source: "file" };
  }
  const gitignoreContent = await readOptionalFile(
    resolve(rootPath, GITIGNORE_FILE_NAME),
  ).catch(() => null);
  return {
    content: buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent),
    source: "template",
  };
}

export type WorkspaceFileSearchIgnoreTransform = "sync-gitignore" | "reset-defaults";

/**
 * Settings page section operations (return new content to fill the edit box; written to disk only on save):
 * sync-gitignore rewrites only the gitignore sync section; reset-defaults resets only the default exclusion section;
 * both keep user content outside the markers, see each pure function's contract for details.
 */
export async function transformWorkspaceFileSearchIgnore(
  rootPath: string,
  transform: WorkspaceFileSearchIgnoreTransform,
): Promise<{ content: string }> {
  const ignorePath = await resolveWorkspaceFileSearchIgnorePath(rootPath);
  const existing = await readOptionalFile(ignorePath).catch(() => null);
  const gitignoreContent = await readOptionalFile(
    resolve(rootPath, GITIGNORE_FILE_NAME),
  ).catch(() => null);
  const currentContent = existing ?? buildWorkspaceFileSearchIgnoreTemplate(gitignoreContent);
  const content =
    transform === "sync-gitignore"
      ? syncWorkspaceFileSearchIgnoreFromGitignore(currentContent, gitignoreContent)
      : resetWorkspaceFileSearchIgnoreDefaults(currentContent, gitignoreContent);
  return { content };
}

/** Settings page save: atomically writes the whole file, and the next scan reads the new content. */
export async function writeWorkspaceFileSearchIgnore(
  rootPath: string,
  content: string,
): Promise<void> {
  const ignorePath = await resolveWorkspaceFileSearchIgnorePath(rootPath);
  await atomicWriteIgnoreFile(ignorePath, content);
}
