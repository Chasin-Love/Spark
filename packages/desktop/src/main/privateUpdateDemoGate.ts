// Spark: decides when the update animation preview plays, and waits for the main window first.
// Pure logic with injected helpers, so it can be tested without Electron.

export interface DemoGateDeps<T> {
  /** Returns the visible main window, or undefined while there is none. */
  findHost: () => T | undefined;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** Polls until a visible host window exists, then waits settleMs more. Resolves undefined on timeout. */
export async function waitForVisibleHost<T>(
  deps: DemoGateDeps<T>,
  options: { timeoutMs?: number; pollMs?: number; settleMs?: number } = {},
): Promise<T | undefined> {
  const timeoutMs = options.timeoutMs ?? 90_000;
  const pollMs = options.pollMs ?? 500;
  const settleMs = options.settleMs ?? 3000;
  const start = deps.now();
  for (;;) {
    const host = deps.findHost();
    if (host) {
      await deps.sleep(settleMs);
      return deps.findHost() ?? host;
    }
    if (deps.now() - start >= timeoutMs) return undefined;
    await deps.sleep(pollMs);
  }
}

/** The preview plays when the env var is 1 (old way) or the one-shot flag file exists. */
export function shouldPlayDemo(options: { env: string | undefined; flagFileExists: boolean }): {
  play: boolean;
  reason: "env" | "flag-file" | "none";
} {
  if (options.env === "1") return { play: true, reason: "env" };
  if (options.flagFileExists) return { play: true, reason: "flag-file" };
  return { play: false, reason: "none" };
}
