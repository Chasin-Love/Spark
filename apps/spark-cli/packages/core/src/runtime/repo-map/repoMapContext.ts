// v121 (idea 1): session repo map assembly. Builds the workspace's orientation map once during context
// initialization over the runtime FileSystemPort (remote-capable), then hands the text to the context builder,
// which renders it as a stable meta_user section. Warn, never block: a missing port or any scan failure degrades
// to no map plus a warning log, and the session starts normally.

import { traceContextToLogContext } from "../deps.js";
import type { FileSystemPort, Logger, TraceContext } from "../deps.js";
import { buildRepoMap, type RepoMapFileSystem } from "./repoMap.js";

/** About 1k tokens of map text: the idea-1 design accepted for v121. */
export const SESSION_REPO_MAP_BUDGET_CHARS = 4096;

/** Per-file cap; the port is asked for at most one byte more so the scanner can still skip oversized files. */
const SESSION_REPO_MAP_MAX_FILE_BYTES = 64 * 1024;

class PortRepoMapFileSystem implements RepoMapFileSystem {
  constructor(private readonly port: FileSystemPort) {}

  async readDir(path: string): Promise<Array<{ isDirectory: boolean; name: string }>> {
    const result = await this.port.listDirectory({ path });
    return result.entries
      .filter(
        (entry) =>
          entry.kind === "file" || entry.kind === "directory" || entry.kind === "symlink",
      )
      .map((entry) => ({ isDirectory: entry.kind === "directory", name: entry.name }));
  }

  async readFile(path: string): Promise<string> {
    const result = await this.port.readTextFile({
      path,
      maxBytes: SESSION_REPO_MAP_MAX_FILE_BYTES + 1,
    });
    return result.content;
  }
}

export async function buildSessionRepoMap(input: {
  fileSystemPort?: FileSystemPort;
  root: string;
  logger?: Logger;
  traceContext: TraceContext;
}): Promise<string | undefined> {
  const { fileSystemPort, root, logger, traceContext } = input;
  if (!fileSystemPort) return undefined;
  try {
    const map = await buildRepoMap({
      fs: new PortRepoMapFileSystem(fileSystemPort),
      root,
      budgetChars: SESSION_REPO_MAP_BUDGET_CHARS,
      maxFileBytes: SESSION_REPO_MAP_MAX_FILE_BYTES,
    });
    logger?.debug("Repo map built", {
      ...traceContextToLogContext(traceContext),
      filesListed: map.filesListed,
      filesScanned: map.filesScanned,
      truncated: map.truncated,
      chars: map.text.length,
      module: "core.runtime",
    });
    return map.text.length > 0 ? map.text : undefined;
  } catch (error) {
    logger?.warn("Repo map build failed; continuing without it", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      module: "core.runtime",
    });
    return undefined;
  }
}
