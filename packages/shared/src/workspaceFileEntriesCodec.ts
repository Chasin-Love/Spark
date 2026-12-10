import type { WorkspaceFileEntry } from "@spark/shared";

/**
 * Columnar encoding and decoding of workspace file entries (for worker/cross-process transport only, zero runtime dependencies).
 * Each row is `type\trelativePath`: name is the last segment of relativePath, and path is rebuilt from
 * rootPath, so they are not transmitted twice (measured on 370,000 entries: 65.7MB → ~25MB).
 * Unix file names may contain \t, \n, \\, which are escaped when packing and restored when unpacking.
 *
 * Choice of transport form (performance constraints):
 * - The RPC top level returns a bare string: it takes the framework's String fast path (length prefix + raw bytes),
 *   avoiding the escaping overhead of Object JSON.stringify/parse on large strings containing \t\n (measured 6-9s);
 * - A single message does not exceed WORKSPACE_FILE_ENTRIES_CHUNK_SIZE (~4MB): reassembling a large message by frames on the renderer
 *   receiving end is a second-level long main-thread task (measured 4.6-6.3s), and after chunked pulling + yielding to the
 *   event loop between chunks, the main thread handles only one small chunk (~50ms) at any moment, and input never freezes.
 */
const FIELD_SEPARATOR = "\t";
const LINE_SEPARATOR = "\n";

/** The target size of a single chunk (in characters); the caller pulls chunks by totalLength. */
export const WORKSPACE_FILE_ENTRIES_CHUNK_SIZE = 4_000_000;

function escapeField(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n");
}

// A regex restores the escapes in one pass (several times faster than a per-character loop, saving seconds of worker time at 370,000 rows).
const UNESCAPE_PATTERN = /\\(.)/g;

function unescapeField(value: string): string {
  return value.replace(UNESCAPE_PATTERN, (match, char: string) => {
    if (char === "t") {
      return "\t";
    }
    if (char === "n") {
      return "\n";
    }
    return char;
  });
}

export function packWorkspaceFileEntries(entries: WorkspaceFileEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    lines.push(`${entry.type}${FIELD_SEPARATOR}${escapeField(entry.relativePath)}`);
  }
  return lines.join(LINE_SEPARATOR);
}

/**
 * Unpack and rebuild the full entries: name takes the last segment of relativePath, and path is built from rootPath
 * (compatible whether or not rootPath ends with a separator; \ on Windows, / elsewhere).
 */
export function unpackWorkspaceFileEntries(packed: string, rootPath: string): WorkspaceFileEntry[] {
  if (packed.length === 0) {
    return [];
  }
  const separator = rootPath.includes("\\") ? "\\" : "/";
  const prefix =
    rootPath.endsWith("/") || rootPath.endsWith("\\") ? rootPath : `${rootPath}${separator}`;
  const lines = packed.split(LINE_SEPARATOR);
  const entries: WorkspaceFileEntry[] = [];
  for (const line of lines) {
    if (!line) {
      continue;
    }
    const tabAt = line.indexOf(FIELD_SEPARATOR);
    if (tabAt === -1) {
      continue;
    }
    const relativePath = unescapeField(line.slice(tabAt + 1));
    const lastSlash = relativePath.lastIndexOf("/");
    // Under a Windows root, the separators of a posix relative path are also changed back to \, kept consistent with node:path.join.
    const pathPart = separator === "/" ? relativePath : relativePath.split("/").join("\\");
    entries.push({
      name: lastSlash === -1 ? relativePath : relativePath.slice(lastSlash + 1),
      path: `${prefix}${pathPart}`,
      relativePath,
      type: line.slice(0, tabAt) === "directory" ? "directory" : "file",
    });
  }
  return entries;
}
