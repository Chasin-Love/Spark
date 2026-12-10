import { randomUUID } from "node:crypto";
import {
  SPARK_PROCESS_DIAGNOSTIC_PREFIX,
  SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS,
  SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS,
  SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS,
  type SparkProcessDiagnostic,
} from "@spark/shared/process-diagnostic";

export interface CliProcessErrorBoundaryTarget {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CliProcessErrorBoundaryOptions {
  onFatal: (reason: unknown) => void;
  target?: CliProcessErrorBoundaryTarget;
  stderr?: {
    write(chunk: string): unknown;
  };
}

interface MonitoredException {
  error: unknown;
  origin: string;
}

/**
 * Installs the last process-level exception boundary for protocol-type CLIs.
 *
 * Preserves one diagnostic first, then hands over to the entry lifecycle for a bounded shutdown. Unknown exceptions must not keep the process alive taking work,
 * and a write failure on a broken stderr must certainly not be reported recursively; the caller must install the stderr output boundary first.
 */
export function installCliProcessErrorBoundary(
  options: CliProcessErrorBoundaryOptions,
): () => void {
  const target = options.target ?? (process as unknown as CliProcessErrorBoundaryTarget);
  const stderr = options.stderr ?? process.stderr;
  let monitoredException: MonitoredException | undefined;
  let fatal = false;
  const reportFatal = (
    kind: "uncaughtException" | "unhandledRejection",
    origin: string,
    reason: unknown,
  ) => {
    if (fatal) return;
    fatal = true;
    writeProcessErrorDiagnostic(stderr, kind, origin, reason);
    options.onFatal(reason);
  };

  const onUncaughtExceptionMonitor = (error: unknown, origin: unknown): void => {
    monitoredException = {
      error,
      origin: typeof origin === "string" ? origin : "uncaughtException",
    };
  };
  const onUncaughtException = (error: unknown): void => {
    const matchingMonitor = monitoredException?.error === error ? monitoredException : undefined;
    const origin = matchingMonitor ? matchingMonitor.origin : "uncaughtException";
    monitoredException = undefined;
    // Node strict mode fires uncaughtException first, then unhandledRejection after handling.
    // Report uniformly via the rejection listener, avoiding two different errorIds for the same Promise error.
    if (origin === "unhandledRejection") return;
    reportFatal("uncaughtException", origin, error);
  };
  const onUnhandledRejection = (reason: unknown): void => {
    monitoredException = undefined;
    reportFatal("unhandledRejection", "unhandledRejection", reason);
  };

  target.on("uncaughtExceptionMonitor", onUncaughtExceptionMonitor);
  target.on("uncaughtException", onUncaughtException);
  target.on("unhandledRejection", onUnhandledRejection);

  return () => {
    target.off("uncaughtExceptionMonitor", onUncaughtExceptionMonitor);
    target.off("uncaughtException", onUncaughtException);
    target.off("unhandledRejection", onUnhandledRejection);
    monitoredException = undefined;
  };
}

function writeProcessErrorDiagnostic(
  stderr: { write(chunk: string): unknown },
  kind: "uncaughtException" | "unhandledRejection",
  origin: string,
  reason: unknown,
): void {
  try {
    const detail = formatProcessError(reason).slice(0, SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS);
    const diagnostic: SparkProcessDiagnostic = {
      version: 1,
      errorId: randomUUID(),
      kind,
      origin: origin === "unhandledRejection" ? origin : "uncaughtException",
      name: (reason instanceof Error ? reason.name || "Error" : "Error").slice(
        0,
        SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS,
      ),
      message: (reason instanceof Error ? reason.message : detail).slice(
        0,
        SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS,
      ),
      ...(reason instanceof Error && reason.stack ? { stack: detail } : {}),
      occurredAt: Date.now(),
    };
    // Root cause: while the process was alive, old stderr only went to debug; the Electron SDK could not capture child-process exceptions.
    // Adds a single-line structured event for the Host to forward at once, keeping readable text compatible with old Hosts and the crash tail.
    stderr.write(
      `${SPARK_PROCESS_DIAGNOSTIC_PREFIX}${JSON.stringify(diagnostic)}\n[spark] process error kind=${kind} origin=${origin}\n${detail}\n`,
    );
  } catch {
    // Diagnostic output must not break through the process-level exception boundary again.
  }
}

function formatProcessError(reason: unknown): string {
  if (reason instanceof Error) {
    return reason.stack || `${reason.name}: ${reason.message}`;
  }
  if (typeof reason === "string") {
    return reason;
  }
  try {
    const serialized = JSON.stringify(reason);
    return serialized === undefined ? String(reason) : serialized;
  } catch {
    return String(reason);
  }
}
