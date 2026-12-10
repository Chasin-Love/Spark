import { lstat, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, isAbsolute } from "node:path";

import type { SessionDataDirectory, SessionDataFilesPort, SessionDataFile } from "./contract.js";

export type { SessionDataDirectory, SessionDataFilesPort } from "./contract.js";

export interface NodeSessionDataFilesOptions {
  cliStorageRoot: string;
  /** Returns \`<cli>/memories/projects/<slug>-<hash>/memory\`; deletes its parent directory.*/
  memoryRoot(directory: SessionDataDirectory): string;
}

/** Where the session directories (one subdirectory per session) and the model call traces (one file per session) are located.*/
const SESSION_DIRECTORY_ROOTS = ["artifacts", "exec", "agents", "sessions"] as const;
const MODEL_IO_DIRECTORIES = ["debug", "rollout"] as const;
const MEMORY_PROJECTS_PATH = ["memories", "projects"] as const;
// The session ID is spliced directly into the path, so it must be a single safe file name segment.
const SAFE_SESSION_ID = /^[A-Za-z0-9_-]+$/;

export function createNodeSessionDataFiles(
  options: NodeSessionDataFilesOptions,
): SessionDataFilesPort {
  const root = options.cliStorageRoot;
  const sessionPaths = (sessionId: string) => {
    if (!SAFE_SESSION_ID.test(sessionId)) throw new Error("session-data.invalid-session-id");
    return [
      ...SESSION_DIRECTORY_ROOTS.map((name) => join(root, name, sessionId)),
      ...MODEL_IO_DIRECTORIES.map((name) => join(root, name, `model-io-${sessionId}.jsonl`)),
    ];
  };
  const memoryPath = (directory: SessionDataDirectory) => {
    const projectFolder = dirname(options.memoryRoot(directory));
    const projects = join(root, ...MEMORY_PROJECTS_PATH);
    const inside = relative(projects, projectFolder);
    // Only direct subdirectories of memories/projects are allowed, to prevent the resolved result from going out of bounds and deleting elsewhere.
    if (
      !inside ||
      inside.startsWith("..") ||
      isAbsolute(inside) ||
      inside.includes("/") ||
      inside.includes("\\")
    )
      throw new Error("session-data.memory-outside-storage");
    return projectFolder;
  };
  const measureAll = async (paths: string[]) =>
    (await Promise.all(paths.map(measurePath))).reduce((sum, bytes) => sum + bytes, 0);
  const removeAll = async (paths: string[]) => {
    const bytes = await measureAll(paths);
    // rm does not follow symlinks inside the directory; when the top level is a link only the link itself is deleted.
    await Promise.all(paths.map((path) => rm(path, { recursive: true, force: true })));
    return bytes;
  };
  const listSessionFiles = async (sessionId: string): Promise<SessionDataFile[]> => {
    const result: SessionDataFile[] = [];
    for (const path of sessionPaths(sessionId)) {
      const kind = path === join(root, "artifacts", sessionId) ? "artifact" : "record";
      const walk = async (current: string): Promise<void> => {
        let stats;
        try {
          stats = await lstat(current);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        if (stats.isSymbolicLink()) {
          result.push({
            name: basename(current),
            relativePath: relative(root, current),
            kind,
            bytes: 0,
          });
          return;
        }
        if (stats.isDirectory()) {
          for (const entry of await readdir(current)) await walk(join(current, entry));
          return;
        }
        result.push({
          name: basename(current),
          relativePath: relative(root, current),
          kind,
          bytes: stats.size,
        });
      };
      // If a storage category directory has been replaced with a link, user files must not be cleaned up along the ancestor link.
      const parent = await lstat(dirname(path)).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (parent?.isSymbolicLink()) throw new Error("session-data.symlink-root");
      await walk(path);
    }
    return result.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  };
  const removeSession = async (
    sessionId: string,
    retained: readonly string[] = [],
  ): Promise<number> => {
    const paths = sessionPaths(sessionId);
    const manifest = await listSessionFiles(sessionId);
    if (!retained.length) {
      await removeAll(paths);
      return manifest.reduce((sum, file) => sum + file.bytes, 0);
    }
    // The attachment files needed for URI location are kept, and the body, execution log or other exclusive attachments are never left behind because of a reference.
    const keep = (file: SessionDataFile) =>
      file.kind === "artifact" && retained.some((id) => file.name.includes(id));
    let bytes = 0;
    for (const file of manifest) {
      if (keep(file)) continue;
      await rm(join(root, file.relativePath), { force: true });
      bytes += file.bytes;
    }
    for (const path of paths.slice(1)) await rm(path, { recursive: true, force: true });
    return bytes;
  };
  return {
    measureSession: async (sessionId) => measureAll(sessionPaths(sessionId)),
    removeSession,
    listSessionFiles,
    measureMemory: async (directory) => measureAll([memoryPath(directory)]),
    removeMemory: async (directory) => removeAll([memoryPath(directory)]),
  };
}

async function measurePath(path: string): Promise<number> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  if (stats.isSymbolicLink()) return 0;
  if (!stats.isDirectory()) return stats.size;
  const entries = await readdir(path);
  const sizes = await Promise.all(entries.map((entry) => measurePath(join(path, entry))));
  return sizes.reduce((sum, bytes) => sum + bytes, 0);
}
