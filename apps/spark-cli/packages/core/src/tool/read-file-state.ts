// ============================================================
// Read File State Helpers
// ============================================================

import { createHash } from "node:crypto";
import { platform as currentPlatform } from "node:process";
import { normalizeToolPathForComparison } from "./path-normalization.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "./types.js";

type ReadFileStatePlatform = NodeJS.Platform;

export function createReadFileStatePathKey(
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): string {
  return normalizeToolPathForComparison(filePath, platform);
}

/**
 * One record per file: Read, Write, Edit and workflow drafts overwrite the file's old record; Bash backfill and Recall injection
 * add one only when the file has no record yet. Delete-then-write keeps the Map's iteration order the most-recent-write order.
 *
 * Fix reason: with several records per path+offset+limit, finding the 'latest view' meant walking the whole table; cold recovery picked
 * by yet another rule, and the same stretch of history deduplicated differently before and after a restart.
 */
export function setReadFileStateEntry(
  readFileState: ReadFileStateMap,
  entry: ReadFileStateEntry,
  platform: ReadFileStatePlatform = currentPlatform,
): void {
  const key = createReadFileStatePathKey(entry.path, platform);
  readFileState.delete(key);
  readFileState.set(key, entry);
}

/** The tool input's raw spelling; not recorded when it equals the normalized path.*/
export function requestedPathField(
  requestedPath: string | undefined,
  path: string,
): Pick<ReadFileStateEntry, "requestedPath"> {
  return requestedPath === undefined || requestedPath === path ? {} : { requestedPath };
}

export function findLatestReadFileState(
  readFileState: ReadFileStateMap | undefined,
  filePath: string,
  platform: ReadFileStatePlatform = currentPlatform,
): ReadFileStateEntry | undefined {
  return readFileState?.get(createReadFileStatePathKey(filePath, platform));
}

export function normalizeReadFileStateMtimeMs(mtimeMs: number | undefined): number | undefined {
  if (mtimeMs === undefined) return undefined;
  return Math.floor(mtimeMs);
}

/**
 * The body hash in the read-state snapshot: sha256, lowercase hex. Computed over UTF-16LE, i.e. the JS string's code units hashed as-is,
 * so equal hashes are equivalent to equal strings. Not UTF-8: it rewrites every lone surrogate to U+FFFD, so two bodies
 * differing by only one lone surrogate would hash alike, unlike comparing the bodies themselves.
 */
export function hashReadFileStateContent(content: string): string {
  return createHash("sha256").update(content, "utf16le").digest("hex");
}

/**
 * Whether the read-state record's body equals the current content (used by the pre-write stale check when mtime moved forward).
 * Records with a body compare bodies; records rebuilt from a new snapshot on cold recovery or rewind have only contentSha256, and the current content's hash is compared,
 * with the same result.
 */
export function readFileStateContentMatches(entry: ReadFileStateEntry, content: string): boolean {
  if (entry.content !== undefined) return entry.content === content;
  return entry.contentSha256 === hashReadFileStateContent(content);
}
