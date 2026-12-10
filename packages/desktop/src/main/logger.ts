import { mkdirSync, appendFileSync } from "node:fs";
import { mkdir, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createLocalTtftLogQueue, formatTimestamp } from "@spark/shared";
import { cleanupExpiredLogFiles, LOG_RETENTION_DAYS } from "./logRetention.js";
import { getAppConfigDir, maybeThrowInjectedFsFault } from "@spark/services/node";

function getLogDir() {
  const e2eLogDir =
    process.env.SPARK_ENV === "test" ? process.env.SPARK_E2E_RUNTIME_LOG_DIR?.trim() : undefined;
  if (e2eLogDir) {
    return e2eLogDir;
  }
  return join(getAppConfigDir(), "logs");
}

// Ensure the log directory exists at startup
const LOG_DIR = getLogDir();
mkdirSync(LOG_DIR, { recursive: true });

const logRetentionResult = cleanupExpiredLogFiles(LOG_DIR);
if (logRetentionResult.failedFiles.length > 0) {
  safeConsoleWrite(
    "warn",
    `[log-retention] failed to delete expired logs from ${LOG_DIR}:`,
    logRetentionResult.failedFiles,
    `retentionDays=${LOG_RETENTION_DAYS}`,
  );
}

type LogLevel = "debug" | "info" | "warn" | "error";

let reportedTtftDrops = 0;
const localTtftLogs = createLocalTtftLogQueue(async (entries, dropped) => {
  const files = new Map<string, string>();
  for (const entry of entries) files.set(entry.path, (files.get(entry.path) ?? "") + entry.line);
  for (const [path, contents] of files) {
    await mkdir(dirname(path), { recursive: true });
    maybeThrowInjectedFsFault({ operation: "appendFile", path });
    const loss =
      dropped > reportedTtftDrops
        ? `[ttft] ${JSON.stringify({ event: "ttft.log.dropped", count: dropped })}\n`
        : "";
    await appendFile(path, loss + contents, "utf8");
    reportedTtftDrops = dropped;
  }
});
export async function flushLocalTtftLogs(): Promise<void> {
  await localTtftLogs.flush();
}

function isBrokenPipeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EPIPE"
  );
}

function ignoreBrokenPipeStreamError(error: Error): void {
  // After a WDIO / dev runner finishes, it may close the stdout/stderr pipes first, while the main process log is still flushing.
  // stream error is an async event, and try/catch around console.log does not necessarily catch it; swallow EPIPE uniformly here.
  if (!isBrokenPipeError(error)) {
    throw error;
  }
}

process.stdout.on("error", ignoreBrokenPipeStreamError);
process.stderr.on("error", ignoreBrokenPipeStreamError);

function safeConsoleWrite(level: LogLevel, ...args: unknown[]): void {
  const consoleFn =
    level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  try {
    consoleFn(...args);
  } catch (error) {
    // After the dev script or parent terminal exits, Electron main's stdout/stderr pipes may already be closed.
    // console.* would then throw EPIPE, and log output must not be allowed to kill the main process in return; the file log keeps writing.
    if (!isBrokenPipeError(error)) {
      throw error;
    }
  }
}

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function write(level: LogLevel, source: string, ...args: unknown[]) {
  const now = new Date();
  const ts = formatTimestamp(now);
  const pid = process.pid;
function serializeLogArg(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) {
    const parts = [`${value.name}: ${value.message}`];
    if (value.stack) parts.push(value.stack);
    const cause = (value as { cause?: unknown }).cause;
    if (cause !== undefined) parts.push(`cause: ${serializeLogArg(cause)}`);
    return parts.join("\n");
  }
  if (value === undefined) return "undefined";
  try {
    const json = JSON.stringify(value);
    // Error-like or non-enumerable objects stringify to "{}" and erase the diagnostic.
    if (json === "{}") {
      const fallback = String(value);
      return fallback === "[object Object]" ? json : fallback;
    }
    return json;
  } catch {
    return String(value);
  }
}

  const message = args.map(serializeLogArg).join(" ");
  const line = `[${ts}] [${level}] [pid:${pid}] [${source}] ${message}\n`;
  const logDir = getLogDir();
  const filePath = join(logDir, `${formatDate(now)}.log`);
  // TTFT passes through renderer IPC and the host relay; only the dedicated marker is diverted, avoiding observation sync writes slowing the measured chain.
  if (message.includes("[ttft] ")) {
    localTtftLogs.enqueue({ path: filePath, line });
    return;
  }
  mkdirSync(logDir, { recursive: true });

  // Keep console output too for dev debugging; console also gets a timestamp and PID, aligned with the file format
  safeConsoleWrite(level, `[${ts}] [pid:${pid}] [${source}]`, ...args);

  try {
    maybeThrowInjectedFsFault({ operation: "appendFile", path: filePath });
    appendFileSync(filePath, line);
  } catch {
    // A log write failure should not affect the app running
  }
}

function writeDedicated(filePrefix: string, level: LogLevel, source: string, ...args: unknown[]) {
  const now = new Date();
  const ts = formatTimestamp(now);
  const pid = process.pid;
  const message = args.map(serializeLogArg).join(" ");
  const line = `[${ts}] [${level}] [pid:${pid}] [${source}] ${message}\n`;
  const logDir = getLogDir();
  mkdirSync(logDir, { recursive: true });
  // Bugfix: when remote-control relay traces mixed into the main log, files in the directory multiplied quickly and manual troubleshooting lost clarity.
  // Divert the high-frequency trace into a logs subdirectory here, avoiding impact on main-log browsing and export locating.
  const dedicatedDir = join(logDir, "web-remote-control");
  mkdirSync(dedicatedDir, { recursive: true });
  const filePath = join(dedicatedDir, `${filePrefix}-${formatDate(now)}.log`);

  try {
    maybeThrowInjectedFsFault({ operation: "appendFile", path: filePath });
    appendFileSync(filePath, line);
  } catch {
    // A log write failure should not affect the app running
  }
}

/**
 * Main-process log, written by default to ~/.spark/v2/logs/YYYY-MM-DD.log; E2E tests use a per-worker directory.
 * Console output is also kept for dev debugging
 */
export const logger = {
  // High-frequency browser/CDP protocol details are recorded only in local dev, avoiding production log volume on the order of the command flow.
  debug: (...args: unknown[]) => {
    if (process.env.NODE_ENV !== "production") {
      write("debug", "main", ...args);
    }
  },
  info: (...args: unknown[]) => write("info", "main", ...args),
  warn: (...args: unknown[]) => write("warn", "main", ...args),
  error: (...args: unknown[]) => write("error", "main", ...args),

  /** Renderer logs come in over IPC and this method writes them into the same file */
  fromRenderer: (level: LogLevel, args: unknown[]) => write(level, "renderer", ...args),
};

/**
 * Dedicated log for the Web remote control relay message trace.
 * Only for high-frequency chain troubleshooting, written separately to avoid drowning the main log file.
 */
export const webRemoteControlRelayLogger = {
  info: (...args: unknown[]) =>
    writeDedicated("web-remote-control-relay", "info", "web-remote-control-relay", ...args),
  warn: (...args: unknown[]) =>
    writeDedicated("web-remote-control-relay", "warn", "web-remote-control-relay", ...args),
  error: (...args: unknown[]) =>
    writeDedicated("web-remote-control-relay", "error", "web-remote-control-relay", ...args),
};
