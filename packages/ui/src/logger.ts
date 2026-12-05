import { formatLogPrefix } from "@spark/shared";

export type LogLevel = "debug" | "info" | "warn" | "error";

type DesktopLogLevel = Exclude<LogLevel, "debug">;

type DesktopLogBridgeWindow = Window & {
  zcode?: {
    log?: (level: DesktopLogLevel, args: unknown[]) => void;
  };
};

function isRendererProductionBuild(): boolean {
  const viteProduction =
    ((import.meta as ImportMeta & { env?: { readonly PROD?: boolean } }).env ?? {}).PROD === true;
  // Vitest's import.meta.env.PROD is fixed at the transform stage, and the NODE_ENV fallback lets the production branch
  // be verified by unit tests; the actual renderer build still follows Vite's PROD flag.
  return (
    viteProduction || (typeof process !== "undefined" && process.env.NODE_ENV === "production")
  );
}

function isRendererLoggingDisabled(): boolean {
  return (
    (
      globalThis as typeof globalThis & {
        __ZCODE_RENDERER_DISABLE_LOGGING__?: boolean;
      }
    ).__ZCODE_RENDERER_DISABLE_LOGGING__ === true
  );
}

const consoleFns: Record<LogLevel, (...args: unknown[]) => void> = {
  debug: console.debug,
  info: console.log,
  warn: console.warn,
  error: console.error,
};

export function isLoggerLevelEnabled(_level: LogLevel): boolean {
  // In a production build all renderer log levels are disabled; the guard is exposed so callers exit before constructing a heavy payload.
  return !isRendererProductionBuild() && !isRendererLoggingDisabled();
}

function log(level: LogLevel, ...args: unknown[]) {
  // In a production build renderer logs are a direct no-op, so console formatting, IPC forwarding and writing to disk do not slow down the render main thread.
  if (!isLoggerLevelEnabled(level)) {
    return;
  }
  consoleFns[level](formatLogPrefix("ui"), ...args);
  // When the ui package is typechecked on its own, it cannot get the window.zcode declaration injected by the desktop renderer,
  // and the Electron bridge accepts only info/warn/error; passing debug through as is would make both the types and the host protocol inconsistent.
  // The bridge shape is explicitly narrowed here, and only the levels the main process truly supports are forwarded.
  if (level !== "debug" && typeof window !== "undefined") {
    // Pure frontend state modules such as tabStore now also print info logs in Vitest's Node environment.
    // If window were accessed unconditionally here, a test would throw a ReferenceError as soon as it triggered logging,
    // turning into "introducing new test noise for the sake of troubleshooting". First confirm it is running in a browser environment, then go through the desktop bridge.
    (window as DesktopLogBridgeWindow).zcode?.log?.(level, args);
  }
}

function lifecycleLog(level: DesktopLogLevel, ...args: unknown[]) {
  // A production bundle by default keeps only filtered lifecycle diagnostics, to avoid turning message-stream logs back on.
  // Tests and fault injection can still turn off all renderer logs through an explicit global switch.
  if (isRendererLoggingDisabled()) {
    return;
  }
  if (isRendererProductionBuild()) {
    if (typeof window !== "undefined") {
      (window as DesktopLogBridgeWindow).zcode?.log?.(level, args);
    }
    return;
  }
  log(level, ...args);
}

export const logger = {
  debug: (...args: unknown[]) => log("debug", ...args),
  info: (...args: unknown[]) => log("info", ...args),
  warn: (...args: unknown[]) => log("warn", ...args),
  error: (...args: unknown[]) => log("error", ...args),
  lifecycle: {
    info: (...args: unknown[]) => lifecycleLog("info", ...args),
    warn: (...args: unknown[]) => lifecycleLog("warn", ...args),
    error: (...args: unknown[]) => lifecycleLog("error", ...args),
  },
  /** A log with a traceId prefix, used for end-to-end tracing */
  trace: (traceId: string, level: LogLevel, ...args: unknown[]) => {
    log(level, `[trace:${traceId}]`, ...args);
  },
};

/**
 * The sole renderer exit for in-process memory local diagnostic logs.
 * It is an exception to the "official monitoring chain" in the renderer's production log policy: production builds still write to disk through the desktop bridge (at most one line every 60s,
 * written only on change), and on Web with no bridge it is a no-op. Business modules must not borrow it to bypass the production gate.
 */
export function logMemoryDiagnostics(line: string): void {
  if (isRendererLoggingDisabled()) {
    return;
  }
  if (typeof window !== "undefined") {
    const bridge = (window as DesktopLogBridgeWindow).zcode?.log;
    if (bridge) {
      bridge("info", [line]);
      return;
    }
  }
  if (!isRendererProductionBuild()) {
    consoleFns.info(formatLogPrefix("ui"), line);
  }
}
