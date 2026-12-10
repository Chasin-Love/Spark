// Windows locks a freshly built .exe while antivirus, SmartScreen or the search indexer scan it,
// and a running .exe cannot be overwritten. A plain copyFile then dies with EBUSY/EPERM/EACCES.
// These helpers retry with backoff, then fall back to: copy to a side file, move the old (locked)
// file aside, and rename the new one into place. Warn, never silently give up.
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

const LOCK_CODES = new Set(["EBUSY", "EPERM", "EACCES", "EMFILE", "ENFILE"]);
export const COPY_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 8000, 8000];

export function isLockError(error) {
  return Boolean(error) && LOCK_CODES.has(error.code);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fallbackCopySync(source, destination) {
  const side = `${destination}.new-${process.pid}`;
  const aside = `${destination}.old-${process.pid}`;
  // Read and write bytes ourselves: this avoids the OS fast-copy path that trips on scanner locks.
  writeFileSync(side, readFileSync(source));
  try {
    if (existsSync(destination)) renameSync(destination, aside);
    renameSync(side, destination);
  } catch (error) {
    rmSync(side, { force: true });
    throw error;
  }
  try {
    rmSync(aside, { force: true });
  } catch {
    // The old file may still be locked by a running app; leaving it is harmless.
  }
}

export function copyFileRobustSync(source, destination, options = {}) {
  const delays = options.delays ?? COPY_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? sleepSync;
  const copy = options.copy ?? copyFileSync;
  const fallback = options.fallback ?? fallbackCopySync;
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      copy(source, destination);
      return { method: "copy", attempts: attempt + 1 };
    } catch (error) {
      if (!isLockError(error)) throw error;
      lastError = error;
      if (attempt < delays.length) {
        console.warn(
          `[spark] ${destination} is locked (${error.code}); retrying in ${delays[attempt]} ms (${attempt + 1}/${delays.length}). Antivirus or a running app may hold it.`,
        );
        sleep(delays[attempt]);
      }
    }
  }
  console.warn(`[spark] copy still locked (${lastError.code}); using the side-file and rename fallback.`);
  fallback(source, destination);
  return { method: "fallback", attempts: delays.length + 1 };
}

export async function copyFileRobust(source, destination, options = {}) {
  const delays = options.delays ?? COPY_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const { copyFile } = await import("node:fs/promises");
  const copy = options.copy ?? copyFile;
  const fallback = options.fallback ?? (async (s, d) => fallbackCopySync(s, d));
  let lastError;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      await copy(source, destination);
      return { method: "copy", attempts: attempt + 1 };
    } catch (error) {
      if (!isLockError(error)) throw error;
      lastError = error;
      if (attempt < delays.length) {
        console.warn(
          `[spark] ${destination} is locked (${error.code}); retrying in ${delays[attempt]} ms (${attempt + 1}/${delays.length}). Antivirus or a running app may hold it.`,
        );
        await sleep(delays[attempt]);
      }
    }
  }
  console.warn(`[spark] copy still locked (${lastError.code}); using the side-file and rename fallback.`);
  await fallback(source, destination);
  return { method: "fallback", attempts: delays.length + 1 };
}
