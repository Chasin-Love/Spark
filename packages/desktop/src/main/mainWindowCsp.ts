import type { Session } from "electron";
import { LOCAL_MEDIA_PREVIEW_SCHEME } from "@spark/shared";

/**
 * Content-Security-Policy for the main app window (#45e).
 *
 * Goals that need no knowledge of which remote hosts the app talks to: no plugins/objects, no <base>
 * hijack, no form posts to other sites, and no scripts from other origins. connect-src stays open to
 * http(s)/ws(s) because the agent server and model endpoints are user-chosen.
 *
 * Mode (env SPARK_CSP_MODE): "report" (default: header is Report-Only, nothing is blocked, violations
 * show in DevTools), "enforce" (blocks), "off". Warn, never block, until enforcement is checked on a real
 * run. The policy has not been exercised against the full renderer here.
 */
export type MainWindowCspMode = "report" | "enforce" | "off";

export function resolveMainWindowCspMode(value: string | undefined): MainWindowCspMode {
  const v = (value ?? "").trim().toLowerCase();
  return v === "enforce" || v === "off" ? v : "report";
}

export function buildMainWindowCsp(options: { devOrigin?: string | undefined } = {}): string {
  const dev = options.devOrigin ? ` ${options.devOrigin}` : "";
  // The startup splash is one inline module script, so script-src keeps 'unsafe-inline'.
  // Dev (Vite) also needs eval and its websocket.
  const scriptSrc = `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${options.devOrigin ? " 'unsafe-eval'" : ""}${dev}`;
  return [
    "default-src 'self'",
    scriptSrc,
    `style-src 'self' 'unsafe-inline'${dev}`,
    `img-src 'self' data: blob: file: http: https: ${LOCAL_MEDIA_PREVIEW_SCHEME}:`,
    `media-src 'self' data: blob: file: http: https: ${LOCAL_MEDIA_PREVIEW_SCHEME}:`,
    "font-src 'self' data:",
    "connect-src 'self' http: https: ws: wss: data: blob:",
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data: http: https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

/** Adds the CSP header to main-window documents only (not sub-resources, not other sessions). */
export function installMainWindowCsp(
  session: Pick<Session, "webRequest">,
  options: { mode: MainWindowCspMode; devOrigin?: string | undefined },
): void {
  if (options.mode === "off") return;
  const header =
    options.mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";
  const policy = buildMainWindowCsp({ devOrigin: options.devOrigin });
  session.webRequest.onHeadersReceived((details, callback) => {
    if (details.resourceType !== "mainFrame") {
      callback({});
      return;
    }
    const responseHeaders = { ...(details.responseHeaders ?? {}), [header]: [policy] };
    callback({ responseHeaders });
  });
}
