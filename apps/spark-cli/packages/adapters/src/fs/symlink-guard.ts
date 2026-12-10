// Symlink write protection: verify every parent directory level before writing a draft, refusing to write outside the workspace through a symlink (ZP-20261110-04).
// Split out of index.ts so the adapter main file grows by the fewest lines for this fix.

import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export class SymlinkWriteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SymlinkWriteRefusedError";
  }
}

/**
 * lstat level by level from \`base\` (exclusive) to \`target\`; reject if any level is a symlink.
 *
 * Why stop at \`target\`: \`atomicWrite\` only checks the last level, and a parent directory link would be followed by rename to outside the project
 * (ZP-20261110-04: the draft directory linked to the user config directory, and the overwritten SessionStart command hook there ran right after).
 * No need to check below nonexistent levels: later mkdir only creates real directories, and ENOENT / ENOTDIR returns immediately.
 * \`base\` itself is not verified: reaching the project root through a link is legitimate.
 */
export async function assertNoSymlinkBetween(base: string, target: string): Promise<void> {
  const rel = relative(base, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new SymlinkWriteRefusedError(`Refusing to write outside symlink-free base: ${target}`);
  }

  let current = base;
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      const code = getNodeErrorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") return;
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw new SymlinkWriteRefusedError(
        `Refusing to write through symlink: ${current} (under ${base})`,
      );
    }
  }
}

export function getNodeErrorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}
