// v121 (idea 1): repo map - a ranked map of the workspace's key symbols for the model's context.
// Idea from aider's repo map (Apache-2.0); all code is Spark's own. No parser dependency: a line-based
// extractor for TS/JS/TSX top-level declarations. Warn, never block: any read failure just drops the file.

import { basename, dirname, extname, join, relative } from "node:path";

/** Minimal file access so the map is testable without the runtime FileSystemPort. */
export interface RepoMapFileSystem {
  readDir(path: string): Promise<Array<{ isDirectory: boolean; name: string }>>;
  readFile(path: string): Promise<string>;
  /** Present only while a caller needs timestamps (cache validation); the build-once policy of the session map does not call it. */
  statMtimeMs?(path: string): Promise<number>;
}

export interface RepoMapOptions {
  budgetChars?: number;
  fs: RepoMapFileSystem;
  maxFileBytes?: number;
  maxFiles?: number;
  root: string;
}

export interface RepoMapResult {
  filesListed: number;
  filesScanned: number;
  text: string;
  truncated: boolean;
}

export const REPO_MAP_DEFAULT_BUDGET_CHARS = 4096;
export const REPO_MAP_DEFAULT_MAX_FILES = 2000;
export const REPO_MAP_DEFAULT_MAX_FILE_BYTES = 64 * 1024;

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIPPED_DIRECTORIES = new Set([
  ".git",
  ".idea",
  ".next",
  ".turbo",
  ".vscode",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
]);

interface SourceFile {
  content: string;
  path: string; // workspace-relative, forward slashes
}

interface RankedFile {
  imports: string[]; // resolved workspace-relative paths this file imports
  path: string;
  score: number;
  symbols: string[];
}

/** True when a file name is generated or minified and never useful in the map. */
function isGeneratedName(path: string): boolean {
  const leaf = basename(path);
  return (
    leaf.endsWith(".min.js") ||
    leaf.endsWith(".d.ts") ||
    leaf.endsWith(".test.ts") ||
    leaf.endsWith(".test.tsx") ||
    leaf.endsWith(".spec.ts") ||
    leaf.endsWith(".spec.js") ||
    leaf.endsWith(".test.js")
  );
}

const MAX_WALK_ENTRIES = 20000;

async function collectSourcePaths(
  fs: RepoMapFileSystem,
  root: string,
  directory: string,
  out: string[],
  walked: { count: number },
): Promise<void> {
  if (walked.count >= MAX_WALK_ENTRIES) return;
  let entries: Array<{ isDirectory: boolean; name: string }>;
  try {
    entries = await fs.readDir(directory);
  } catch {
    return; // warn, never block: an unreadable directory is just absent from the map
  }
  walked.count += entries.length;
  entries = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (walked.count >= MAX_WALK_ENTRIES) return;
    const full = join(directory, entry.name);
    if (entry.isDirectory) {
      if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith(".")) continue;
      await collectSourcePaths(fs, root, full, out, walked);
      continue;
    }
    if (!SOURCE_EXTENSIONS.has(extname(entry.name))) continue;
    const rel = relative(root, full).replace(/\\/g, "/");
    if (isGeneratedName(rel)) continue;
    out.push(rel);
  }
}

async function readSourceFiles(
  fs: RepoMapFileSystem,
  root: string,
  paths: string[],
  maxFiles: number,
  maxFileBytes: number,
): Promise<SourceFile[]> {
  // Over the read cap, keep the shallower files first: they carry the project structure,
  // and an alphabetical cut would starve whole trees of a big repo.
  const selected = [...paths]
    .sort(
      (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b),
    )
    .slice(0, maxFiles);
  const files: SourceFile[] = [];
  for (const rel of selected) {
    try {
      const content = await fs.readFile(join(root, rel));
      if (content.length > maxFileBytes) continue;
      files.push({ content, path: rel });
    } catch {
      continue;
    }
  }
  return files;
}

function trimSignature(line: string): string {
  let text = line.trim();
  // Keep the declaration, drop the body: cut at the first " {" or "=>" outside brackets.
  let depth = 0;
  let cut = text.length;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!;
    if (c === "(" || c === "[" || c === "<") depth += 1;
    else if (c === ")" || c === "]" || c === ">") depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === "{" ) {
      cut = i;
      break;
    } else if (depth === 0 && c === "=" && text[i + 1] === ">") {
      cut = i;
      break;
    }
  }
  text = text.slice(0, cut).trim().replace(/[;=]\s*$/, "").trim();
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

const DECLARATION =
  /^export\s+(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|const|let|enum)\s+\w+/;

/** Line-based top-level declarations of one TS/JS file. Own heuristic, not a parser. */
export function extractSymbols(content: string): string[] {
  const symbols: string[] = [];
  for (const raw of content.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith(" ") || line.startsWith("\t")) continue; // top level only
    if (!DECLARATION.test(line)) continue;
    const signature = trimSignature(line);
    if (signature) symbols.push(signature);
    if (symbols.length >= 12) break; // per-file cap keeps one loud file from eating the budget
  }
  return symbols;
}

const IMPORT_FROM = /(?:import|export)[^'"]*from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/;

function resolveImport(fromPath: string, specifier: string, known: Set<string>): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = join(dirname(fromPath), specifier).replace(/\\/g, "/");
  const candidates = [
    base,
    ...[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].map((ext) => `${base}${ext}`),
    ...[".ts", ".tsx", ".js", ".jsx"].map((ext) => `${base}/index${ext}`),
  ];
  for (const candidate of candidates) {
    const normalized = candidate.replace(/^\.\//, "");
    if (known.has(normalized)) return normalized;
  }
  return null;
}

/** Rank files like aider does, simplified: inbound imports weigh most, symbol mentions add. */
function rankFiles(files: SourceFile[], symbolsByPath: Map<string, string[]>): RankedFile[] {
  const known = new Set(files.map((file) => file.path));
  const inbound = new Map<string, number>();
  const importsByPath = new Map<string, string[]>();
  for (const file of files) {
    const resolved: string[] = [];
    for (const line of file.content.split("\n")) {
      const match = IMPORT_FROM.exec(line);
      const specifier = match?.[1] ?? match?.[2];
      if (!specifier) continue;
      const target = resolveImport(file.path, specifier, known);
      if (target && target !== file.path && !resolved.includes(target)) {
        resolved.push(target);
        inbound.set(target, (inbound.get(target) ?? 0) + 1);
      }
    }
    importsByPath.set(file.path, resolved);
  }

  const ranked: RankedFile[] = files.map((file) => {
    const symbols = symbolsByPath.get(file.path) ?? [];
    return { imports: importsByPath.get(file.path) ?? [], path: file.path, score: 0, symbols };
  });
  // Symbol mentions: a symbol named in another file counts once per mentioning file.
  const nameByPath = new Map<string, string[]>();
  for (const file of ranked) {
    nameByPath.set(
      file.path,
      file.symbols
        .map((signature) => /(?:function\*?|class|interface|type|const|let|enum)\s+(\w+)/.exec(signature)?.[1])
        .filter((name): name is string => Boolean(name)),
    );
  }
  for (const file of ranked) {
    let mentions = 0;
    const names = nameByPath.get(file.path) ?? [];
    if (names.length > 0) {
      for (const other of files) {
        if (other.path === file.path) continue;
        for (const name of names) {
          if (new RegExp(`\\b${name}\\b`).test(other.content)) {
            mentions += 1;
            break; // one mentioning file counts once, however many symbols it uses
          }
        }
      }
    }
    file.score = (inbound.get(file.path) ?? 0) * 3 + mentions;
  }
  return ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

/** Build the ranked repo map text. Never throws: failures shrink the map, they never block a turn. */
export async function buildRepoMap(options: RepoMapOptions): Promise<RepoMapResult> {
  const budget = options.budgetChars ?? REPO_MAP_DEFAULT_BUDGET_CHARS;
  const maxFiles = options.maxFiles ?? REPO_MAP_DEFAULT_MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? REPO_MAP_DEFAULT_MAX_FILE_BYTES;
  const walked = { count: 0 };
  const paths: string[] = [];
  await collectSourcePaths(options.fs, options.root, options.root, paths, walked);
  const files = await readSourceFiles(options.fs, options.root, paths, maxFiles, maxFileBytes);

  const symbolsByPath = new Map<string, string[]>();
  for (const file of files) {
    const symbols = extractSymbols(file.content);
    if (symbols.length > 0) symbolsByPath.set(file.path, symbols);
  }
  const ranked = rankFiles(
    files.filter((file) => symbolsByPath.has(file.path)),
    symbolsByPath,
  );

  const lines: string[] = [];
  let used = 0;
  let listed = 0;
  let truncated = false;
  for (const file of ranked) {
    const block = `${file.path}:\n${file.symbols.map((symbol) => `  ${symbol}`).join("\n")}\n`;
    if (used + block.length > budget) {
      truncated = true;
      break;
    }
    lines.push(block);
    used += block.length;
    listed += 1;
  }
  return {
    filesListed: listed,
    filesScanned: files.length,
    text: lines.join("\n").trimEnd(),
    truncated,
  };
}
