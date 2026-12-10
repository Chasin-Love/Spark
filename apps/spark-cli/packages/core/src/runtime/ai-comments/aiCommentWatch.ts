// v122 (idea 2): watch files for AI comments. A comment ending in "AI!" (act) or "AI?" (answer) in any editor is
// picked up and handed to the session, like aider's watch mode (Apache-2.0; all code here is Spark's own).
// v142 widening: the comment syntax follows the file type (// for C-family, # for scripting/config, -- for
// SQL, ; for ini, one-line /* */ for stylesheets, one-line <!-- --> for markup); the marker stays AI! / AI?.
// Warn, never block: any watch or read failure just disables pickup, the session is never affected.

import { watch, type FSWatcher } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";

/** Comment syntax, per file type. Line comments run to the end of the line; block comments must open
 *  and close on the SAME line (a multi-line block never fires). The marker stays AI! / AI? everywhere. */
type AiCommentStyle =
  | { kind: "line"; prefix: string }
  | { kind: "block"; open: string; close: string };

const SLASH: AiCommentStyle = { kind: "line", prefix: "//" };
const HASH: AiCommentStyle = { kind: "line", prefix: "#" };
const DASH: AiCommentStyle = { kind: "line", prefix: "--" };
const SEMI: AiCommentStyle = { kind: "line", prefix: ";" };
const C_BLOCK: AiCommentStyle = { kind: "block", open: "/*", close: "*/" };
const HTML_BLOCK: AiCommentStyle = { kind: "block", open: "<!--", close: "-->" };

const COMMENT_STYLES_BY_EXTENSION: Record<string, readonly AiCommentStyle[]> = {
  // C-family and friends: //
  ".ts": [SLASH], ".tsx": [SLASH], ".js": [SLASH], ".jsx": [SLASH], ".mjs": [SLASH], ".cjs": [SLASH],
  ".c": [SLASH], ".h": [SLASH], ".cpp": [SLASH], ".cxx": [SLASH], ".cc": [SLASH], ".hpp": [SLASH],
  ".cs": [SLASH], ".java": [SLASH], ".go": [SLASH], ".rs": [SLASH], ".swift": [SLASH],
  ".kt": [SLASH], ".kts": [SLASH], ".scala": [SLASH], ".dart": [SLASH], ".groovy": [SLASH], ".zig": [SLASH],
  ".php": [SLASH, HASH],
  // Scripting and config: #
  ".py": [HASH], ".pyi": [HASH], ".sh": [HASH], ".bash": [HASH], ".zsh": [HASH],
  ".yaml": [HASH], ".yml": [HASH], ".toml": [HASH], ".rb": [HASH], ".pl": [HASH], ".pm": [HASH],
  ".ps1": [HASH], ".psm1": [HASH], ".gd": [HASH], ".r": [HASH], ".jl": [HASH],
  // SQL and friends: --
  ".sql": [DASH], ".lua": [DASH], ".hs": [DASH],
  // ini: ;
  ".ini": [SEMI],
  // Stylesheets: /* */ on one line
  ".css": [C_BLOCK], ".scss": [C_BLOCK], ".less": [C_BLOCK],
  // Markup: <!-- --> on one line
  ".html": [HTML_BLOCK], ".htm": [HTML_BLOCK], ".xml": [HTML_BLOCK], ".svg": [HTML_BLOCK], ".vue": [HTML_BLOCK],
};

/** Every file type the AI comment watch picks up, for the settings text and the tests. */
export const AI_COMMENT_WATCH_EXTENSIONS: readonly string[] = Object.keys(COMMENT_STYLES_BY_EXTENSION);

/** Directories never watched for trigger comments. */
const IGNORED_DIRS = new Set(["node_modules", "dist", ".git", ".spark", "out", "build", "coverage"]);

export type AiCommentKind = "act" | "answer";

export interface AiTriggerComment {
  /** 1-based line of the comment. */
  line: number;
  kind: AiCommentKind;
  /** The comment text without the marker, trimmed. */
  text: string;
  /** Stable identity while the comment stays on the same line: kind + text. */
  key: string;
}

const TRIGGER = /^(.*?)\s*AI([!?])\s*$/;

function commentTextsOnLine(line: string, styles: readonly AiCommentStyle[]): string[] {
  const texts: string[] = [];
  for (const style of styles) {
    if (style.kind === "line") {
      const at = line.indexOf(style.prefix);
      if (at >= 0) texts.push(line.slice(at + style.prefix.length));
      continue;
    }
    const openAt = line.indexOf(style.open);
    const closeAt = line.lastIndexOf(style.close);
    if (openAt >= 0 && closeAt > openAt + style.open.length) {
      texts.push(line.slice(openAt + style.open.length, closeAt));
    }
  }
  return texts;
}

/** Extract trigger comments from one file's content. The comment style comes from the file's extension;
 *  no extension keeps the original // behavior. Pure, never throws. */
export function extractTriggerComments(content: string, extension?: string): AiTriggerComment[] {
  const styles =
    extension === undefined
      ? [SLASH]
      : COMMENT_STYLES_BY_EXTENSION[extension.toLowerCase()] ?? [];
  const out: AiTriggerComment[] = [];
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index++) {
    for (const commentText of commentTextsOnLine(lines[index], styles)) {
      const triggerMatch = TRIGGER.exec(commentText.trim());
      if (!triggerMatch) continue;
      const text = triggerMatch[1].trim();
      const kind: AiCommentKind = triggerMatch[2] === "!" ? "act" : "answer";
      out.push({ line: index + 1, kind, text, key: `${kind}:${text}` });
      break; // one trigger per line is enough
    }
  }
  return out;
}

/** Rewrite one trigger comment's marker to "AI." so it does not retrigger (aider's convention). Never throws. */
export async function settleTriggerComment(absolutePath: string, line: number): Promise<boolean> {
  try {
    const content = await readFile(absolutePath, "utf8");
    const lines = content.split("\n");
    const target = lines[line - 1];
    if (target === undefined) return false;
    const settled = target.replace(/AI([!?])(\s*)$/, "AI.$2");
    if (settled === target) return false;
    lines[line - 1] = settled;
    await writeFile(absolutePath, lines.join("\n"), "utf8");
    return true;
  } catch {
    return false;
  }
}

export interface AiCommentWatchOptions {
  root: string;
  /** Debounce per file; a burst of saves fires once. */
  debounceMs?: number;
  onTrigger: (path: string, comment: AiTriggerComment) => void;
  /** Called once when watching could not start; the feature is then off, the session unaffected. */
  onUnavailable?: (reason: string) => void;
}

export interface AiCommentWatchHandle {
  close(): void;
}

function isWatchedPath(relativePath: string): boolean {
  if (!(extname(relativePath).toLowerCase() in COMMENT_STYLES_BY_EXTENSION)) return false;
  const parts = relativePath.split(/[\\/]/);
  return !parts.some((part) => IGNORED_DIRS.has(part));
}

/**
 * Watches the workspace for newly added trigger comments. Each file's known comments are snapshotted on first
 * sight and after each pickup, so comments that already existed at session start never fire. Recursive fs.watch
 * works on Windows (the target laptop) and on Linux with Node 20+; anything else reports once via onUnavailable.
 */
export function startAiCommentWatch(options: AiCommentWatchOptions): AiCommentWatchHandle {
  const debounceMs = options.debounceMs ?? 750;
  const known = new Map<string, Set<string>>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;
  let watcher: FSWatcher | undefined;

  const scanFile = async (absolutePath: string) => {
    if (closed) return;
    let content: string;
    try {
      content = await readFile(absolutePath, "utf8");
    } catch {
      return; // gone or unreadable: warn-never-block means skip
    }
    const found = extractTriggerComments(content, extname(absolutePath));
    const seen = known.get(absolutePath);
    if (!seen) {
      // First sight of the file: snapshot only, so comments present at session start never fire.
      known.set(absolutePath, new Set(found.map((comment) => comment.key)));
      return;
    }
    for (const comment of found) {
      if (seen.has(comment.key)) continue;
      seen.add(comment.key);
      options.onTrigger(absolutePath, comment);
    }
  };

  try {
    watcher = watch(
      options.root,
      { recursive: true },
      (_event, filename) => {
        if (closed || !filename) return;
        const relativePath = filename.toString();
        if (!isWatchedPath(relativePath)) return;
        const absolutePath = join(options.root, relativePath);
        const existing = pending.get(absolutePath);
        if (existing) clearTimeout(existing);
        pending.set(
          absolutePath,
          setTimeout(() => {
            pending.delete(absolutePath);
            void scanFile(absolutePath);
          }, debounceMs),
        );
      },
    );
    watcher.on("error", (error) => {
      closed = true;
      options.onUnavailable?.(error instanceof Error ? error.message : String(error));
    });
  } catch (error) {
    closed = true;
    options.onUnavailable?.(error instanceof Error ? error.message : String(error));
  }

  return {
    close() {
      closed = true;
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
      watcher?.close();
    },
  };
}
