type HostStructuredLogLevel = "info" | "warn" | "error";

interface HostStructuredLog {
  level: HostStructuredLogLevel;
  source: string;
  message: string;
}

interface HostLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

interface RawStreamLog {
  kind: "stdout" | "stderr";
  message: string;
}

interface EmitStructuredLogEntry extends HostStructuredLog {
  timestamp: string;
}

/** v168: lets the welcome animation see the host's own log lines (names and timings only) to know when the home page has its data. */
const hostLogListeners = new Set<(message: string) => void>();
export function onHostLogMessage(listener: (message: string) => void): () => void {
  hostLogListeners.add(listener);
  return () => hostLogListeners.delete(listener);
}

/**
 * host now reports logs over both stdout/stderr and postMessage.
 * If main wrote both to disk immediately, the same log line would appear twice.
 * Trust the structured postMessage first; only when host exits without ever emitting structured logs
 * are the early-cached stdout/stderr replayed as the fallback log.
 */
export function createHostLogRelay(
  label: string,
  logger: HostLogger,
  emitStructuredLogToRenderer?: (entry: EmitStructuredLogEntry) => void,
) {
  let hasStructuredLog = false;
  const rawLogs: RawStreamLog[] = [];

  function emitRawLog(rawLog: RawStreamLog): void {
    if (rawLog.kind === "stderr") {
      if (isNodeWarning(rawLog.message)) {
        logger.warn(`[host-stderr] (${label}):`, formatNodeWarning(rawLog.message));
        return;
      }

      logger.error(`[host-stderr] (${label}):`, rawLog.message);
      return;
    }

    logger.info(`[host-stdout] (${label}):`, rawLog.message);
  }

  function emitStructuredLog(entry: EmitStructuredLogEntry): void {
    const line = `[host-log] (${label}) [${entry.source}] ${entry.message}`;
    if (hostLogListeners.size > 0) {
      for (const l of [...hostLogListeners]) {
        try {
          l(entry.message);
        } catch {
          // a listener must never break logging
        }
      }
    }
    if (entry.level === "error") {
      logger.error(line);
      return;
    }

    if (entry.level === "warn") {
      logger.warn(line);
      return;
    }

    logger.info(line);
  }

  return {
    onStdout(message: string): void {
      if (hasStructuredLog) {
        return;
      }

      rawLogs.push({ kind: "stdout", message });
    },

    onStderr(message: string): void {
      if (hasStructuredLog) {
        return;
      }

      rawLogs.push({ kind: "stderr", message });
    },

    onStructuredLog(entry: HostStructuredLog): void {
      hasStructuredLog = true;
      rawLogs.length = 0;
      const structuredEntry = {
        ...entry,
        timestamp: new Date().toLocaleTimeString(undefined, {
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      } satisfies EmitStructuredLogEntry;
      emitStructuredLog(structuredEntry);
      emitStructuredLogToRenderer?.(structuredEntry);
    },

    flushRawLogs(): void {
      if (hasStructuredLog) {
        rawLogs.length = 0;
        return;
      }

      for (const rawLog of rawLogs) {
        emitRawLog(rawLog);
      }
      rawLogs.length = 0;
    },
  };
}

function isNodeWarning(message: string): boolean {
  // Node warnings from an Electron utility process's early startup appear only on stderr.
  // Such warnings are not connection failures, and the fallback replay must keep warn semantics, avoiding remote connection logs being dyed error.
  return /^\(node:\d+\)\s+(?:ExperimentalWarning|DeprecationWarning|Warning):/u.test(
    message.trimStart(),
  );
}

function formatNodeWarning(message: string): string {
  // A Node warning's second line is usually just the --trace-warnings hint, and showing it on the connection page looks like error detail.
  // The remote connection log keeps only the first line's core warning; full troubleshooting can re-enable trace via dev launch flags.
  return message.trimStart().split(/\r?\n/u)[0]?.trimEnd() ?? message.trim();
}

