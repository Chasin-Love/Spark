import type { BrowserPageState } from "@spark/shared";
import type { ControlledViewWebContents } from "./browserCommandTypes.js";

/**
 * A navigation command's default navigation budget is 10s. A timeout or a real loadURL error must return failure;
 * errors must not be swallowed into a forged success, or the model would keep building locators on the wrong page.
 */
export const DEFAULT_NAVIGATE_SETTLE_MS = 10_000;

export class BrowserNavigationTimeoutError extends Error {
  override name = "BrowserNavigationTimeoutError";
}

/**
 * Browser navigation allowlist: only http/https and exactly about:blank.
 * Arbitrary about:* must not be let through.
 */
export function isAllowedBrowserUrl(rawUrl: string): boolean {
  if (rawUrl === "about:blank") return true;
  try {
    const u = new URL(rawUrl);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Item 30: complete a bare address the agent typed ("youtube", "youtube.com", "localhost:3000") before navigating.
 * Navigation only: it never turns text into a search, and anything else is returned unchanged (and then blocked as before).
 */
export function completeBareNavigateUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || /^about:/i.test(trimmed) || /\s/.test(trimmed)) {
    return raw;
  }
  if (/^[a-z0-9][a-z0-9-]*$/i.test(trimmed) && /[a-z]/i.test(trimmed) && trimmed.toLowerCase() !== "localhost") {
    return `https://${trimmed.toLowerCase()}.com`;
  }
  const host = trimmed.split(/[/?#]/, 1)[0] ?? "";
  const hostname = host.replace(/:\d+$/, "");
  const local = /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+)$/i.test(hostname);
  if (local) {
    return `http://${trimmed}`;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/i.test(host)) {
    return `https://${trimmed}`;
  }
  return raw;
}

export function now(): number {
  return Date.now();
}

export function readState(wc: ControlledViewWebContents): BrowserPageState {
  return {
    url: safe(() => wc.getURL(), ""),
    title: safe(() => wc.getTitle(), ""),
    canGoBack: safe(() => wc.canGoBack(), false),
    canGoForward: safe(() => wc.canGoForward(), false),
  };
}

/** loadURL races the timeout/cancellation; only a real completion counts as navigation success. */
export async function settleNavigation(
  loadPromise: Promise<void>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new DOMException("aborted", "AbortError");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new BrowserNavigationTimeoutError(`Navigation timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new DOMException("aborted", "AbortError"));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([loadPromise, timeout, aborted]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}
