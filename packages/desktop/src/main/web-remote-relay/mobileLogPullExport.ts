// "Pull phone logs": send mobile-log-pull-request to the paired phone, writing shard by shard into
// ~/.spark/export-log/mobile-logs-<device>-<time>.jsonl, then pop a dialog with the path when done.
// Entry points: the Help menu, the remote-control panel's connection card.
// File structure: first line header (kind=mobile-log-pull), one log per line in the middle, last line summary.
// The file is created only when the first shard arrives (or the pull ends successfully), opened exclusively with wx: cases like busy that "fail before starting"
// never touch disk, and never truncate or delete another export's same-named file.
// On failure: keep the partial file when entries written > 0; otherwise delete the file.
// Logs uniformly `[web-remote-control] spark_rc_log_pull_start/_result`; result carries outcome, elapsed time, byte count and error code.

import { mkdir, open, rm, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { toZhOrEnLocale, type Locale } from "@spark/shared";
import {
  MobileLogPullError,
  type MobileLogPullErrorCode,
  type MobileLogPullQuery,
  type MobileLogPullShard,
  type MobileLogPullSummary,
} from "#src/main/web-remote-relay/mobileLogPull.js";
import {
  sanitizeMobileLogPathSegment,
  serializeMobileLogEntry,
} from "#src/main/web-remote-relay/mobileLogSink.js";

/** Pulls the last 24 hours at all levels by default; a 200k-entry safety valve. */
export const MOBILE_LOG_PULL_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MOBILE_LOG_PULL_DEFAULT_MAX_ENTRIES = 200_000;

export interface MobileLogPullExportDependencies {
  findTarget(windowId: number | undefined): { windowId: number; deviceLabel: string } | undefined;
  pull(
    windowId: number,
    query: MobileLogPullQuery,
    onShard: (shard: MobileLogPullShard) => Promise<void>,
  ): Promise<MobileLogPullSummary>;
  exportDir: string;
  locale: Locale;
  now?: () => Date;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
  /** The real-time upload log directory, also told in the dialog. */
  realtimeLogDir: string;
  /** Returns the index of the clicked button. */
  showMessage(options: {
    type: "info" | "warning";
    title: string;
    message: string;
    detail: string;
    buttons: string[];
  }): Promise<number>;
  showItemInFolder(path: string): void | Promise<void>;
}

export type MobileLogPullExportResult =
  | { status: "exported"; path: string; summary: MobileLogPullSummary }
  | { status: "failed"; code: MobileLogPullErrorCode; path?: string; error: string };

const TEXT = {
  "zh-CN": {
    title: "Pull Mobile Logs",
    done: (count: number) => `Exported ${count} mobile log entries.`,
    truncated: "Logs exceeded the limit; only the newest entries were kept.",
    partial: (count: number) => `Pull interrupted; ${count} entries were saved.`,
    path: "File",
    realtime: "Realtime upload log folder",
    openFolder: "Show in Folder",
    ok: "OK",
    errors: {
      "not-paired": "No mobile device is connected. Pair a phone via remote control first.",
      busy: "A mobile log pull is already running. Please wait for it to finish.",
      unsupported: "The mobile app does not support log pulling. Update the app and try again.",
      timeout: "The phone did not respond. Keep the app in the foreground and try again.",
      disconnected: "Remote control disconnected; the pull was aborted.",
      "mobile-error": "The phone returned an error.",
      "invalid-shard": "Received log data could not be parsed or written.",
    } satisfies Record<MobileLogPullErrorCode, string>,
  },
  "en-US": {
    title: "Pull Mobile Logs",
    done: (count: number) => `Exported ${count} mobile log entries.`,
    truncated: "Logs exceeded the limit; only the newest entries were kept.",
    partial: (count: number) => `Pull interrupted; ${count} entries were saved.`,
    path: "File",
    realtime: "Realtime upload log folder",
    openFolder: "Show in Folder",
    ok: "OK",
    errors: {
      "not-paired": "No mobile device is connected. Pair a phone via remote control first.",
      busy: "A mobile log pull is already running. Please wait for it to finish.",
      unsupported: "The mobile app does not support log pulling. Update the app and try again.",
      timeout: "The phone did not respond. Keep the app in the foreground and try again.",
      disconnected: "Remote control disconnected; the pull was aborted.",
      "mobile-error": "The phone returned an error.",
      "invalid-shard": "Received log data could not be parsed or written.",
    } satisfies Record<MobileLogPullErrorCode, string>,
  },
} as const;

function formatFileTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function toPullError(error: unknown): MobileLogPullError {
  return error instanceof MobileLogPullError
    ? error
    : new MobileLogPullError(
        "invalid-shard",
        error instanceof Error ? error.message : String(error),
      );
}

type MobileLogExportOutcome =
  | { ok: true; path: string; summary: MobileLogPullSummary; bytes: number }
  | { ok: false; error: MobileLogPullError; path?: string; bytes: number };

/** The pull-result log: success and failure share one line format, easy to grep spark_rc_log_pull. */
function logPullResult(
  dependencies: MobileLogPullExportDependencies,
  input: {
    startedAtMs: number;
    outcome: MobileLogExportOutcome;
  },
): void {
  const { outcome } = input;
  const fields = {
    ...(outcome.ok ? { request_id: outcome.summary.requestId } : {}),
    outcome: outcome.ok ? "ok" : "error",
    ...(outcome.ok ? {} : { error_code: outcome.error.code, error_msg: outcome.error.message }),
    duration_ms: Math.max(0, (dependencies.now?.() ?? new Date()).getTime() - input.startedAtMs),
    bytes: outcome.bytes,
    entries: outcome.ok ? outcome.summary.entryCount : outcome.error.entryCount,
    ...(outcome.ok
      ? {
          shards: outcome.summary.shardCount,
          compressed_shards: outcome.summary.compressedShardCount,
          truncated: outcome.summary.truncated,
        }
      : {}),
    ...(outcome.path ? { file: basename(outcome.path) } : {}),
  };
  if (outcome.ok) {
    dependencies.logger.info("[web-remote-control] spark_rc_log_pull_result", fields);
  } else {
    dependencies.logger.warn("[web-remote-control] spark_rc_log_pull_result", fields);
  }
}

/** Pull and write the file (no UI at all); every failure converges into MobileLogPullError, never thrown outward. */
async function exportMobileLogsToFile(
  dependencies: MobileLogPullExportDependencies,
  input: {
    target: { windowId: number; deviceLabel: string };
    query: MobileLogPullQuery;
  },
): Promise<MobileLogExportOutcome> {
  const now = dependencies.now ?? (() => new Date());
  const startedAt = now();
  const deviceSegment = sanitizeMobileLogPathSegment(input.target.deviceLabel, "mobile");
  const filePath = join(
    dependencies.exportDir,
    `mobile-logs-${deviceSegment}-${formatFileTimestamp(startedAt)}.jsonl`,
  );
  dependencies.logger.info("[web-remote-control] spark_rc_log_pull_start", {
    window: input.target.windowId,
    since_ts: input.query.sinceTs,
    until_ts: input.query.untilTs,
    max_entries: input.query.maxEntries,
  });

  // The file is lazily created inside the closure, with an object carrying the handle, avoiding TS mis-narrowing a let variable after closure assignment.
  const file: { handle?: FileHandle } = {};
  let bytes = 0;
  const write = async (text: string) => {
    let handle = file.handle;
    if (!handle) {
      await mkdir(dependencies.exportDir, { recursive: true });
      // wx: fail when a same-named file already exists; never truncate another export.
      handle = await open(filePath, "wx");
      file.handle = handle;
      const header = `${JSON.stringify({
        kind: "mobile-log-pull",
        startedAt: startedAt.toISOString(),
        device: input.target.deviceLabel,
        query: input.query,
      })}\n`;
      await handle.write(header);
      bytes += Buffer.byteLength(header);
    }
    if (!text) return;
    await handle.write(text);
    bytes += Buffer.byteLength(text);
  };

  let outcome: MobileLogExportOutcome;
  try {
    const summary = await dependencies.pull(input.target.windowId, input.query, async (shard) => {
      if (shard.entries.length === 0) return;
      await write(`${shard.entries.map(serializeMobileLogEntry).join("\n")}\n`);
    });
    await write(
      `${JSON.stringify({ kind: "mobile-log-pull-summary", finishedAt: now().toISOString(), ...summary })}\n`,
    );
    outcome = { ok: true, path: filePath, summary, bytes };
  } catch (error) {
    outcome = { ok: false, error: toPullError(error), bytes };
  } finally {
    await file.handle?.close();
  }

  if (!outcome.ok && file.handle) {
    if (outcome.error.entryCount > 0) outcome = { ...outcome, path: filePath };
    else await rm(filePath, { force: true });
  }
  logPullResult(dependencies, { startedAtMs: startedAt.getTime(), outcome });
  return outcome;
}

/** The Help-menu / remote-control-panel entry: pull the last 24 hours and pop a dialog with the result. */
export async function pullAndExportMobileLogs(
  windowId: number | undefined,
  dependencies: MobileLogPullExportDependencies,
): Promise<MobileLogPullExportResult> {
  // The dialog ships only Chinese and English; other UI languages get English.
  const text = TEXT[toZhOrEnLocale(dependencies.locale)];
  const now = dependencies.now ?? (() => new Date());
  const showResult = async (input: {
    type: "info" | "warning";
    message: string;
    path?: string;
  }) => {
    const detailLines = [
      ...(input.path ? [`${text.path}: ${input.path}`] : []),
      `${text.realtime}: ${dependencies.realtimeLogDir}`,
    ];
    const buttons = input.path ? [text.openFolder, text.ok] : [text.ok];
    const response = await dependencies.showMessage({
      type: input.type,
      title: text.title,
      message: input.message,
      detail: detailLines.join("\n"),
      buttons,
    });
    if (input.path && response === 0) await dependencies.showItemInFolder(input.path);
  };
  const reportFailure = async (
    error: MobileLogPullError,
    path?: string,
  ): Promise<MobileLogPullExportResult> => {
    const reason = text.errors[error.code];
    const message = path !== undefined ? `${text.partial(error.entryCount)}\n${reason}` : reason;
    await showResult({ type: "warning", message, path });
    return { status: "failed", code: error.code, error: error.message, ...(path ? { path } : {}) };
  };

  const target = dependencies.findTarget(windowId);
  if (!target) {
    const error = new MobileLogPullError("not-paired", "no paired mobile");
    logPullResult(dependencies, {
      startedAtMs: now().getTime(),
      outcome: { ok: false, error, bytes: 0 },
    });
    return reportFailure(error);
  }

  const outcome = await exportMobileLogsToFile(dependencies, {
    target,
    query: {
      sinceTs: now().getTime() - MOBILE_LOG_PULL_DEFAULT_WINDOW_MS,
      maxEntries: MOBILE_LOG_PULL_DEFAULT_MAX_ENTRIES,
    },
  });
  if (!outcome.ok) return reportFailure(outcome.error, outcome.path);

  const { summary, path } = outcome;
  await showResult({
    type: "info",
    message: summary.truncated
      ? `${text.done(summary.entryCount)}\n${text.truncated}`
      : text.done(summary.entryCount),
    path,
  });
  return { status: "exported", path, summary };
}
