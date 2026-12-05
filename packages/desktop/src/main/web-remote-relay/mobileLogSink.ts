// Desktop persistence of phone real-time logs (mobile-log push frames): files split by "device directory / date_session file",
// a file past its limit rolls to .1/.2..., a device directory past its limit deletes the oldest files, and files older than the retention days are cleaned at first write after startup.
// All IO is async and serial (a single promise chain); a write failure logs one warn only, never affecting the remote-control main chain.
// The directory defaults to ~/.spark/v2/logs/mobile/, so "Export logs" automatically includes it when packing logs/.

import { appendFile, mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { WebRemoteControlMobileLogEntry } from "@spark/shared";

export const MOBILE_LOG_SINK_DEFAULTS = {
  maxFileBytes: 4 * 1024 * 1024,
  maxDeviceDirBytes: 32 * 1024 * 1024,
  retentionDays: 14,
  /** The cap on queued unfinished frames; drop new frames when a phone floods abnormally, preventing unbounded memory growth. */
  maxPendingFrames: 500,
} as const;

const LOG_FILE_SUFFIX = ".jsonl";
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export interface MobileLogSinkTarget {
  /** The device-directory-name source (not yet sanitized). */
  deviceKey: string;
  /** The session-filename source (not yet sanitized). */
  sessionKey: string;
  /** The session metadata written as a new file's first line. */
  header: Record<string, unknown>;
}

export interface MobileLogSink {
  append(target: MobileLogSinkTarget, events: readonly WebRemoteControlMobileLogEntry[]): void;
  /** Wait for queued writes to finish (used by unit tests and before exit). */
  flush(): Promise<void>;
  readonly rootDir: string;
}

export interface MobileLogSinkOptions {
  rootDir: string;
  maxFileBytes?: number;
  maxDeviceDirBytes?: number;
  retentionDays?: number;
  now?: () => Date;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}

/** Filename sanitization: keep only [A-Za-z0-9._-], fold the rest into _; empty/all-dot values fall back to fallback. */
export function sanitizeMobileLogPathSegment(value: string, fallback: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return cleaned && !/^\.+$/.test(cleaned) ? cleaned : fallback;
}

function formatLocalDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** One log -> JSONL line: time as a readable ISO time, all other fields preserved as-is. */
export function serializeMobileLogEntry(entry: WebRemoteControlMobileLogEntry): string {
  return JSON.stringify({
    time: new Date(entry.ts).toISOString(),
    ts: entry.ts,
    level: entry.level,
    ...(entry.tag !== undefined ? { tag: entry.tag } : {}),
    ...(entry.name !== undefined ? { name: entry.name } : {}),
    ...(entry.message !== undefined ? { message: entry.message } : {}),
  });
}

interface OpenFileState {
  baseName: string;
  part: number;
  size: number;
}

function partFileName(baseName: string, part: number): string {
  return part === 0 ? `${baseName}${LOG_FILE_SUFFIX}` : `${baseName}.${part}${LOG_FILE_SUFFIX}`;
}

async function listLogFiles(
  dir: string,
): Promise<Array<{ name: string; size: number; mtimeMs: number }>> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: Array<{ name: string; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    if (!name.endsWith(LOG_FILE_SUFFIX)) continue;
    const info = await stat(join(dir, name)).catch(() => null);
    if (info?.isFile()) files.push({ name, size: info.size, mtimeMs: info.mtimeMs });
  }
  return files;
}

export function createMobileLogSink(options: MobileLogSinkOptions): MobileLogSink {
  const maxFileBytes = options.maxFileBytes ?? MOBILE_LOG_SINK_DEFAULTS.maxFileBytes;
  const maxDeviceDirBytes = options.maxDeviceDirBytes ?? MOBILE_LOG_SINK_DEFAULTS.maxDeviceDirBytes;
  const retentionDays = options.retentionDays ?? MOBILE_LOG_SINK_DEFAULTS.retentionDays;
  const now = options.now ?? (() => new Date());
  const openFiles = new Map<string, OpenFileState>();
  const warnedKeys = new Set<string>();
  let retentionChecked = false;
  let queue: Promise<void> = Promise.resolve();
  let pendingFrames = 0;
  let droppedFrames = 0;

  async function cleanupExpiredFiles(): Promise<void> {
    const cutoffMs = now().getTime() - retentionDays * MILLISECONDS_PER_DAY;
    const deviceDirs = await readdir(options.rootDir).catch(() => [] as string[]);
    for (const deviceDir of deviceDirs) {
      const dir = join(options.rootDir, deviceDir);
      for (const file of await listLogFiles(dir)) {
        if (file.mtimeMs < cutoffMs) await unlink(join(dir, file.name)).catch(() => {});
      }
    }
  }

  /** When a device directory passes its cap, delete oldest files by mtime (except the file being written). */
  async function enforceDeviceDirCap(dir: string, currentFileName: string): Promise<void> {
    const files = await listLogFiles(dir);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    files.sort((left, right) => left.mtimeMs - right.mtimeMs);
    for (const file of files) {
      if (total <= maxDeviceDirBytes) break;
      if (file.name === currentFileName) continue;
      await unlink(join(dir, file.name)).catch(() => {});
      total -= file.size;
    }
  }

  /** On the process's first write to a session file, continue after the existing largest shard (restart/reconnect never overwrites old files). */
  async function resumeFileState(dir: string, baseName: string): Promise<OpenFileState> {
    let part = 0;
    while ((await stat(join(dir, partFileName(baseName, part + 1))).catch(() => null)) !== null) {
      part += 1;
    }
    const info = await stat(join(dir, partFileName(baseName, part))).catch(() => null);
    return { baseName, part, size: info?.size ?? 0 };
  }

  async function writeEvents(
    target: MobileLogSinkTarget,
    events: readonly WebRemoteControlMobileLogEntry[],
  ): Promise<void> {
    if (!retentionChecked) {
      retentionChecked = true;
      await cleanupExpiredFiles();
    }
    const deviceDirName = sanitizeMobileLogPathSegment(target.deviceKey, "unknown-device");
    const sessionName = sanitizeMobileLogPathSegment(target.sessionKey, "session");
    const dir = join(options.rootDir, deviceDirName);
    const baseName = `${formatLocalDate(now())}_${sessionName}`;
    const stateKey = `${deviceDirName}/${baseName}`;
    await mkdir(dir, { recursive: true });

    let state = openFiles.get(stateKey);
    if (!state) {
      state = await resumeFileState(dir, baseName);
      openFiles.set(stateKey, state);
    }
    const body = `${events.map(serializeMobileLogEntry).join("\n")}\n`;
    const bodyBytes = Buffer.byteLength(body, "utf8");
    if (state.size > 0 && state.size + bodyBytes > maxFileBytes) {
      state.part += 1;
      state.size = 0;
    }
    const fileName = partFileName(state.baseName, state.part);
    const filePath = join(dir, fileName);
    const isNewFile = state.size === 0;
    let chunk = body;
    if (isNewFile) {
      chunk = `${JSON.stringify({
        kind: "mobile-log-file",
        openedAt: now().toISOString(),
        part: state.part,
        ...target.header,
      })}\n${body}`;
      options.logger.info("[web-remote-control] mobile log file opened", { path: filePath });
    }
    await appendFile(filePath, chunk, "utf8");
    state.size += Buffer.byteLength(chunk, "utf8");
    // Check the directory cap only when opening a new file (including rolls), avoiding a directory scan per frame.
    if (isNewFile) await enforceDeviceDirCap(dir, fileName);
  }

  return {
    rootDir: options.rootDir,
    append(target, events) {
      if (events.length === 0) return;
      if (pendingFrames >= MOBILE_LOG_SINK_DEFAULTS.maxPendingFrames) {
        droppedFrames += 1;
        if (droppedFrames === 1) {
          options.logger.warn("[web-remote-control] mobile log backlog full, dropping frames");
        }
        return;
      }
      pendingFrames += 1;
      queue = queue
        .then(() => writeEvents(target, events))
        .finally(() => {
          pendingFrames -= 1;
        })
        .catch((error: unknown) => {
          const key = `${target.deviceKey}/${target.sessionKey}`;
          if (warnedKeys.has(key)) return;
          warnedKeys.add(key);
          options.logger.warn("[web-remote-control] mobile log write failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    },
    flush() {
      return queue;
    },
  };
}
