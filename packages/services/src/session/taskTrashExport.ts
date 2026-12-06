import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Spark: before a task is deleted (hidden), a FULL JSON copy is written to <configDir>/trash.
 * Throws if the copy cannot be written, so the caller refuses the delete. Never overwrites a file.
 */
export async function writeTaskTrashExport(input: {
  configDir: string;
  params: { taskId: string; workspacePath: string; workspaceIdentity?: string };
  snapshot: unknown;
  now?: Date;
}): Promise<string | null> {
  if (!input.snapshot) return null;
  const dir = join(input.configDir, "trash");
  await mkdir(dir, { recursive: true });
  const now = input.now ?? new Date();
  const safeId = String(input.params.taskId).replace(/[^A-Za-z0-9._-]/g, "_");
  const file = join(dir, `${now.toISOString().replace(/[:.]/g, "-")}-${safeId}.json`);
  await writeFile(
    file,
    JSON.stringify({ exportedAt: now.toISOString(), params: input.params, snapshot: input.snapshot }, null, 2),
    { encoding: "utf8", flag: "wx" },
  );
  const written = await stat(file);
  if (written.size < 2) throw new Error("trash-export.empty");
  return file;
}

export interface TaskTrashEntry {
  fileName: string;
  exportedAt: string;
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  title: string;
  messageCount: number | null;
}

const TRASH_FILE_RE = /^[0-9TZ-]+-[A-Za-z0-9._-]+\.json$/;

/** Only plain file names produced by writeTaskTrashExport are accepted (no paths, no "..", no separators). */
export function isSafeTrashFileName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length < 300 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("..") &&
    TRASH_FILE_RE.test(name)
  );
}

export function parseTaskTrashExport(fileName: string, raw: string): TaskTrashEntry | null {
  try {
    const data = JSON.parse(raw) as {
      exportedAt?: unknown;
      params?: { taskId?: unknown; workspacePath?: unknown; workspaceIdentity?: unknown };
      snapshot?: { meta?: { title?: unknown }; messages?: unknown } | null;
    };
    const p = data.params;
    if (!p || typeof p.taskId !== "string" || typeof p.workspacePath !== "string") return null;
    const title = data.snapshot?.meta?.title;
    return {
      fileName,
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : "",
      taskId: p.taskId,
      workspacePath: p.workspacePath,
      ...(typeof p.workspaceIdentity === "string" ? { workspaceIdentity: p.workspaceIdentity } : {}),
      title: typeof title === "string" && title ? title : p.taskId,
      messageCount: Array.isArray(data.snapshot?.messages) ? data.snapshot.messages.length : null,
    };
  } catch {
    return null;
  }
}

/** Newest first. Unreadable or foreign files are skipped, never touched. */
export async function listTaskTrashExports(configDir: string): Promise<TaskTrashEntry[]> {
  const dir = join(configDir, "trash");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const entries: TaskTrashEntry[] = [];
  for (const name of names) {
    if (!isSafeTrashFileName(name)) continue;
    try {
      const entry = parseTaskTrashExport(name, await readFile(join(dir, name), "utf8"));
      if (entry) entries.push(entry);
    } catch {
      /* skip */
    }
  }
  return entries.sort((a, b) => (a.fileName < b.fileName ? 1 : -1));
}

export async function readTaskTrashEntry(configDir: string, fileName: string): Promise<TaskTrashEntry | null> {
  if (!isSafeTrashFileName(fileName)) return null;
  try {
    return parseTaskTrashExport(fileName, await readFile(join(configDir, "trash", fileName), "utf8"));
  } catch {
    return null;
  }
}

/**
 * v132: "Empty trash". Removes the backup copies written by Delete (only plain trash file names; foreign
 * files are never touched). After this, Restore is no longer possible for those tasks.
 */
export async function purgeTaskTrashExports(configDir: string): Promise<{ removed: number; failed: number }> {
  const dir = join(configDir, "trash");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { removed: 0, failed: 0 };
  }
  let removed = 0;
  let failed = 0;
  for (const name of names) {
    if (!isSafeTrashFileName(name)) continue;
    try {
      await unlink(join(dir, name));
      removed++;
    } catch {
      failed++;
    }
  }
  return { removed, failed };
}
