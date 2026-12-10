import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { stageE2EAppOutput } from "./e2e-app-output-stage.js";

/*
 * Reuse the build-time shared read-only snapshot (docs/testing/conversation-session-automatic-e2e-ci.md, "the shared snapshot reused at build time").
 *
 * Fix reason: every WDIO process copies a desktop artifact per runId and re-seeds an official plugin cache template.
 * macOS copy-on-write costs almost nothing, but Windows has no copy-on-write: copying out (about 6700 files, 157MB,
 * 6650 of them renderer) takes 11s, and seeding the plugin cache takes 8-16s, paid again by every batch of the test pool and CI child shards.
 * With a reused build (SPARK_E2E_SKIP_BUILD=1) the artifacts and CLI do not change across the round, so it is done once by content signature
 * and later batches use it directly. The snapshot is read-only once built; when the signature changes a new one is built, with the same isolation as per-runId copies.
 */

const COMPLETE_MARKER = ".zcode-e2e-snapshot-complete";
const KEEP_SNAPSHOTS = 3;

/** Directory content signature: relative paths + size + mtime. Does not read file content; about 0.3s for 6700 files on Windows */
export function directorySignature(dir: string): string {
  const hash = createHash("sha256");
  const walk = (current: string) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        hash.update(`d:${relative(dir, full)}\n`);
        walk(full);
      } else {
        const info = statSync(full);
        hash.update(`f:${relative(dir, full)}:${info.size}:${Math.trunc(info.mtimeMs)}\n`);
      }
    }
  };
  walk(dir);
  return hash.digest("hex").slice(0, 16);
}

/** A single file's signature (size + mtime). The CLI entry uses it: the CLI is not rebuilt within one round */
export function fileSignature(file: string): string | null {
  if (!existsSync(file)) return null;
  const info = statSync(file);
  return createHash("sha256")
    .update(`${file}:${info.size}:${Math.trunc(info.mtimeMs)}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * Get the snapshot under cacheRoot/key; when missing, build it with build in a temp directory, then rename it over atomically.
 * When multiple processes build at once, only one rename succeeds; the rest drop their temp directories and use the existing one.
 * After building, the oldest snapshots are cleaned up, keeping only the most recent few; ones in use by another run that cannot be deleted are skipped.
 */
export async function ensureSharedSnapshot(input: {
  cacheRoot: string;
  key: string;
  build: (dir: string) => Promise<void>;
  keep?: number;
}): Promise<string> {
  const finalDir = join(input.cacheRoot, input.key);
  if (existsSync(join(finalDir, COMPLETE_MARKER))) return finalDir;
  await mkdir(input.cacheRoot, { recursive: true });
  const tmp = join(input.cacheRoot, `.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  try {
    await input.build(tmp);
    await writeFile(join(tmp, COMPLETE_MARKER), new Date().toISOString());
    if (existsSync(finalDir) && !existsSync(join(finalDir, COMPLETE_MARKER))) {
      // Leftover from a build interrupted halfway: no completion marker, unusable
      await rm(finalDir, { force: true, recursive: true, maxRetries: 3 });
    }
    try {
      await rename(tmp, finalDir);
    } catch (error) {
      if (!existsSync(join(finalDir, COMPLETE_MARKER))) throw error;
    }
  } finally {
    await rm(tmp, { force: true, recursive: true, maxRetries: 3 }).catch(() => undefined);
  }
  await pruneSnapshots(input.cacheRoot, input.key, input.keep ?? KEEP_SNAPSHOTS);
  return finalDir;
}

async function pruneSnapshots(cacheRoot: string, current: string, keep: number) {
  const entries = (await readdir(cacheRoot, { withFileTypes: true })).filter(
    (e) => e.isDirectory() && !e.name.startsWith(".tmp-"),
  );
  const aged = await Promise.all(
    entries.map(async (e) => ({
      name: e.name,
      mtime: (await stat(join(cacheRoot, e.name))).mtimeMs,
    })),
  );
  aged.sort((a, b) => b.mtime - a.mtime);
  for (const old of aged.slice(keep)) {
    if (old.name === current) continue;
    await rm(join(cacheRoot, old.name), { force: true, recursive: true }).catch(() => undefined);
  }
}

/**
 * Prepare the app directory by runId, with the renderer using the shared snapshot: other small directories are copied as usual (cases write startup files into main),
 * and the renderer directory gets a link pointing at the shared snapshot (a junction on Windows, no admin rights needed).
 * Recursively deleting the run directory deletes only the link itself, never reaching into the shared snapshot.
 */
export async function stageE2EAppOutputWithSharedRenderer(input: {
  sourceDir: string;
  destinationDir: string;
  cacheRoot: string;
  linkType?: "junction" | "dir";
}): Promise<{ renderer: string; reused: boolean }> {
  await mkdir(input.destinationDir, { recursive: true });
  const entries = await readdir(input.sourceDir, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((entry) => entry.name !== "renderer")
      .map(async (entry) => {
        const from = join(input.sourceDir, entry.name);
        const to = join(input.destinationDir, entry.name);
        if (entry.isDirectory()) return stageE2EAppOutput(from, to);
        if (!entry.isFile()) throw new Error(`Unsupported E2E app output entry: ${from}`);
        return copyFile(from, to, constants.COPYFILE_FICLONE);
      }),
  );
  const rendererSource = join(input.sourceDir, "renderer");
  if (!existsSync(rendererSource)) return { renderer: "", reused: false };
  const key = directorySignature(rendererSource);
  const existed = existsSync(join(input.cacheRoot, key, COMPLETE_MARKER));
  const renderer = await ensureSharedSnapshot({
    cacheRoot: input.cacheRoot,
    key,
    build: (dir) => stageE2EAppOutput(rendererSource, dir),
  });
  await rm(join(input.destinationDir, "renderer"), { force: true, recursive: true });
  await symlink(
    renderer,
    join(input.destinationDir, "renderer"),
    input.linkType ?? (process.platform === "win32" ? "junction" : "dir"),
  );
  return { renderer, reused: existed };
}
