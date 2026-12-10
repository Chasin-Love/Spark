// Small pure decisions for the desktop main process (kept free of Electron
// imports so they can be tested alone).

/** Help-menu links come from remote config, so only web links may be opened. */
export function isHttpOrHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The fixed Chromium remote debugging port (9229) lets any local program drive
 * the app window. It is OFF unless the user turns it on on purpose, and it is
 * never used by a packaged build.
 */
export function shouldOpenFixedRemoteDebuggingPort(options: {
  isPackaged: boolean;
  env: Record<string, string | undefined>;
}): boolean {
  if (options.isPackaged) return false;
  return options.env.SPARK_ENABLE_FIXED_REMOTE_DEBUGGING_PORT === "1";
}
