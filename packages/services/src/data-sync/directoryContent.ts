import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import type { DataSyncItemSignature } from "@spark/shared";

export interface DirectoryContentScan extends DataSyncItemSignature {
  /** A symlink exists inside the directory (not followed). */
  containsSymlink: boolean;
}

interface DirectoryContentEntry {
  relativePath: string;
  kind: "file" | "directory" | "symlink";
  absolutePath: string;
  size: number;
}

export interface DirectoryContentOptions {
  /** Excluded top-level entry names (for example the `data/` of an inline plugin); signature, hash and export keep the same basis. */
  excludeTopLevel?: readonly string[];
}

/** `path` lies strictly inside `root` (not including root itself). */
export function isPathWithin(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`) &&
    !isAbsolute(relativePath)
  );
}

/** `path` itself, or some ancestor directory of it within `root`, is a symlink. */
export async function hasSymlinkWithin(root: string, path: string): Promise<boolean> {
  let current = path;
  while (isPathWithin(root, current)) {
    if ((await lstat(current)).isSymbolicLink()) return true;
    current = dirname(current);
  }
  return false;
}

/**
 * Recursively lists directory content by lstat, without following internal symlinks. The top-level directory itself is realpath'd by the caller first.
 * The result is sorted by relative path, shared by signature and hash, ensuring the same traversal order on both sides.
 */
async function listDirectoryContent(
  rootPath: string,
  options: DirectoryContentOptions = {},
): Promise<DirectoryContentEntry[]> {
  const excluded = new Set(options.excludeTopLevel ?? []);
  const entries: DirectoryContentEntry[] = [];
  const stack: Array<{ absolutePath: string; relativePath: string }> = [
    { absolutePath: rootPath, relativePath: "" },
  ];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const children = await readdir(current.absolutePath, { withFileTypes: true });
    for (const child of children) {
      if (!current.relativePath && excluded.has(child.name)) continue;
      const absolutePath = join(current.absolutePath, child.name);
      const relativePath = current.relativePath
        ? posix.join(current.relativePath, child.name)
        : child.name;
      if (child.isSymbolicLink()) {
        entries.push({ relativePath, kind: "symlink", absolutePath, size: 0 });
      } else if (child.isDirectory()) {
        entries.push({ relativePath, kind: "directory", absolutePath, size: 0 });
        stack.push({ absolutePath, relativePath });
      } else if (child.isFile()) {
        const stat = await lstat(absolutePath);
        entries.push({ relativePath, kind: "file", absolutePath, size: stat.size });
      }
    }
  }
  return entries.sort((left, right) =>
    left.relativePath < right.relativePath ? -1 : left.relativePath > right.relativePath ? 1 : 0,
  );
}

/** Lightweight signature: file count + total bytes, also reporting internal symlinks. */
export async function scanDirectoryContent(
  rootPath: string,
  options?: DirectoryContentOptions,
): Promise<DirectoryContentScan> {
  const entries = await listDirectoryContent(rootPath, options);
  let fileCount = 0;
  let totalBytes = 0;
  let containsSymlink = false;
  for (const entry of entries) {
    if (entry.kind === "file") {
      fileCount += 1;
      totalBytes += entry.size;
    } else if (entry.kind === "symlink") {
      containsSymlink = true;
    }
  }
  return { fileCount, totalBytes, containsSymlink };
}

/**
 * Directory content hash: computed recursively over "relative path + bytes", independent of mtime and permissions.
 * Each side computes it locally, and only the hash string is sent over the network.
 */
export async function hashDirectoryContent(
  rootPath: string,
  options?: DirectoryContentOptions,
): Promise<string> {
  const hash = createHash("sha256");
  for (const entry of await listDirectoryContent(rootPath, options)) {
    hash.update(`${entry.kind}\0${entry.relativePath}\0`);
    if (entry.kind === "file") {
      const content = await readFile(entry.absolutePath);
      hash.update(`${content.length}\0`);
      hash.update(content);
    } else if (entry.kind === "symlink") {
      hash.update(await readlink(entry.absolutePath));
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}
