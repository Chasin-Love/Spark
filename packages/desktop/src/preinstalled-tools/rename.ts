import { rename } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const RETRYABLE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const FIRST_DELAY_MS = 50;
const MAX_DELAY_MS = 2_000;
const MAX_WAIT_MS = 15_000;

/**
 * Fix reason: on Windows, if any file in a directory is open in another program without delete sharing, the whole directory cannot be renamed.
 * Security software opens new files to scan them shortly after they are written, holding them for tens of milliseconds to about 1.6 seconds (measured in ZCT-2118196504844603392),
 * and the old code gave up after one failed rename, which slower-to-extract Poppler hit every time. Here only this kind of transient occupancy on Windows retries with backoff,
 * waiting at most 15 seconds; other errors, other platforms and failures past the wait ceiling are still thrown as-is.
 */
export async function renamePreinstalledPath(
  from: string,
  to: string,
  options: {
    /** Not passed means no cancel response during the wait - for publishes already admitted that must settle. */
    signal?: AbortSignal;
    onRetry: (detail: { code: string; attempt: number; waitedMs: number }) => void;
  },
): Promise<void> {
  const startedAt = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      const waitedMs = Date.now() - startedAt;
      const remainingMs = MAX_WAIT_MS - waitedMs;
      if (process.platform !== "win32" || !RETRYABLE_CODES.has(code) || remainingMs <= 0)
        throw error;
      options.onRetry({ code, attempt, waitedMs });
      // The last wait is clipped to the ceiling, guaranteeing one more attempt around the 15th second.
      const delayMs = Math.min(FIRST_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS, remainingMs);
      await sleep(delayMs, undefined, { signal: options.signal });
    }
  }
}
