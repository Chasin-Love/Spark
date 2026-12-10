import { BROWSER_LOCAL_PREVIEW_SCHEME, browserPreviewSourceUrl } from "@spark/shared";

export const DEFAULT_BROWSER_URL = "about:blank";

const RECOVERABLE_BROWSER_GUEST_EXIT_REASONS = new Set([
  "abnormal-exit",
  "killed",
  "crashed",
  "oom",
  "memory-eviction",
]);

/**
 * Recover in place only guests that have already run but were abnormally terminated by Chromium.
 *
 * In the past only the `<webview>` DOM was kept, which did not cover the case of its renderer being killed by the system;
 * but a launch/integrity failure is not "the original page was reclaimed", and blindly rebuilding would only form an infinite loop.
 */
export function isRecoverableBrowserGuestExitReason(reason: string): boolean {
  return RECOVERABLE_BROWSER_GUEST_EXIT_REASONS.has(reason);
}

// Electron <webview> tag's synchronous methods (getURL/canGoBack/loadURL/executeJavaScript, etc.), when the
// guest is not yet attached (before dom-ready) or the guest frame is destroyed / being re-attached, throw these two kinds of errors synchronously.
// These are expected races in the webview lifecycle, not real business exceptions. If they were left to be reported through the
// window.onerror global fallback, a single source would take up a huge share of the exception volume, so they must be contained at the call boundary.
const WEBVIEW_DETACHED_ERROR_FRAGMENTS = [
  "must be attached to the DOM",
  "Render frame was disposed",
] as const;

export function isWebviewDetachedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!message) {
    return false;
  }
  return WEBVIEW_DETACHED_ERROR_FRAGMENTS.some((fragment) => message.includes(fragment));
}

/**
 * Safely run one synchronous webview call:
 * - on normal return, return the call's result;
 * - on a lifecycle race error such as "guest not mounted / frame destroyed", swallow it and return the fallback,
 *   optionally recording via onDetached (for debug-level logs, not silently);
 * - other errors keep being thrown upward, so real bugs are not masked.
 */
export function safeWebviewCall<T>(
  call: () => T,
  fallback: T,
  onDetached?: (error: unknown) => void,
): T {
  try {
    return call();
  } catch (error) {
    if (isWebviewDetachedError(error)) {
      onDetached?.(error);
      return fallback;
    }
    throw error;
  }
}

const ALLOWED_BROWSER_PROTOCOLS = new Set([
  "about:",
  "data:",
  "file:",
  `${BROWSER_LOCAL_PREVIEW_SCHEME}:`,
  "http:",
  "https:",
]);

const URL_PROTOCOL_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export interface BrowserGuestFailure {
  exitCode: number;
  reason: string;
}

export interface BrowserState {
  canGoBack: boolean;
  canGoForward: boolean;
  currentUrl: string;
  errorMessage: string | null;
  /**
   * The Chromium net error code of a main-frame load failure.
   *
   * Electron's `<webview>` has no Chrome safety interstitial, and a refused navigation only lands on an empty
   * chrome-error page, which the user sees as pure black. The error code must go into state together with errorMessage, so a readable error state can be drawn
   * and guidance to proceed can be given for certificate-type failures.
   */
  loadErrorCode: number | null;
  /** A process-level failure where the guest never successfully produced a picture; separate from a load error that can draw a readable error state. */
  guestFailure: BrowserGuestFailure | null;
  isLoading: boolean;
  isReady: boolean;
  title: string;
}

export interface BrowserNavigationRequest {
  id: string;
  url: string;
}

export const INITIAL_BROWSER_STATE: BrowserState = {
  canGoBack: false,
  canGoForward: false,
  currentUrl: DEFAULT_BROWSER_URL,
  errorMessage: null,
  loadErrorCode: null,
  guestFailure: null,
  isLoading: false,
  isReady: false,
  title: "",
};

/** The Chromium certificate error code range (ERR_CERT_COMMON_NAME_INVALID … ERR_CERT_KNOWN_INTERCEPTION_BLOCKED). */
const CERTIFICATE_LOAD_ERROR_CODE_MIN = -217;
const CERTIFICATE_LOAD_ERROR_CODE_MAX = -200;

/**
 * Judge whether a load failure comes from a certificate problem.
 *
 * Only certificate-type failures get the hint "you can turn on ignore certificate verification"; for DNS, connection refused, and similar failures this guidance would mislead the user.
 */
export function isCertificateBrowserLoadErrorCode(code: number | null | undefined): boolean {
  if (typeof code !== "number") return false;
  return code >= CERTIFICATE_LOAD_ERROR_CODE_MIN && code <= CERTIFICATE_LOAD_ERROR_CODE_MAX;
}

export function isAllowedBrowserUrl(url: string): boolean {
  try {
    return ALLOWED_BROWSER_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** The system default browser entry accepts Web URLs and file URLs, and cannot reuse the built-in browser's wider local/inline protocol allowlist. */
export function isDefaultBrowserOpenableUrl(url: string): boolean {
  try {
    const protocol = new URL(browserPreviewSourceUrl(url)).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "file:";
  } catch {
    return false;
  }
}

function hasAllowedExplicitProtocol(input: string): boolean {
  const protocol = input.match(URL_PROTOCOL_RE)?.[0].toLowerCase();
  return protocol ? ALLOWED_BROWSER_PROTOCOLS.has(protocol) : false;
}

function hasDisallowedExplicitProtocol(input: string): boolean {
  const match = input.match(URL_PROTOCOL_RE);
  if (!match) {
    return false;
  }

  const protocol = match[0].toLowerCase();
  if (ALLOWED_BROWSER_PROTOCOLS.has(protocol)) {
    return false;
  }

  return !/^\d{1,5}(?:$|[/?#])/.test(input.slice(match[0].length));
}

function parseSchemeLessUrl(input: string): URL | null {
  try {
    const normalizedInput = normalizeBareIpv6LoopbackInput(input);
    return new URL(
      normalizedInput.startsWith("//") ? `http:${normalizedInput}` : `http://${normalizedInput}`,
    );
  } catch {
    return null;
  }
}

function normalizeBareIpv6LoopbackInput(input: string): string {
  if (input === "::1") {
    return "[::1]";
  }

  if (/^::1(?=[:/?#])/.test(input)) {
    return `[::1]${input.slice(3)}`;
  }

  return input;
}

function getSchemeLessExplicitPort(input: string): string | null {
  const normalizedInput = normalizeBareIpv6LoopbackInput(input);
  const withoutLeadingSlashes = normalizedInput.startsWith("//")
    ? normalizedInput.slice(2)
    : normalizedInput;
  const authority = withoutLeadingSlashes.split(/[/?#]/, 1)[0] ?? "";
  const hostWithPort = authority.split("@").at(-1) ?? authority;

  if (hostWithPort.startsWith("[")) {
    return hostWithPort.match(/^\[[^\]]+\]:(\d+)$/)?.[1] ?? null;
  }

  const portMatch = hostWithPort.match(/:(\d+)$/);
  if (!portMatch) {
    return null;
  }

  const host = hostWithPort.slice(0, portMatch.index);
  return host.includes(":") ? null : (portMatch[1] ?? null);
}

function parseIpv4Address(host: string): [number, number, number, number] | null {
  if (!IPV4_RE.test(host)) {
    return null;
  }

  const octets = host.split(".").map((part) => Number(part));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null;
  }

  return octets as [number, number, number, number];
}

function isLocalhostName(host: string): boolean {
  return host === "localhost" || host === "localhost.localdomain" || host.endsWith(".localhost");
}

export function isLocalDevelopmentHost(host: string): boolean {
  const normalizedHost = host.toLowerCase().replace(/^\[(.*)]$/, "$1");
  if (
    isLocalhostName(normalizedHost) ||
    normalizedHost === "::1" ||
    normalizedHost === "0:0:0:0:0:0:0:1" ||
    normalizedHost.endsWith(".local") ||
    normalizedHost.endsWith(".test")
  ) {
    return true;
  }

  const ipv4 = parseIpv4Address(normalizedHost);
  if (!ipv4) {
    return false;
  }

  const [first, second, third, fourth] = ipv4;
  return (
    first === 127 ||
    (first === 0 && second === 0 && third === 0 && fourth === 0) ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

export function isLocalDevelopmentBrowserUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }

    return isLocalDevelopmentHost(parsed.hostname);
  } catch {
    return false;
  }
}

export type MessageLinkOpenTarget = "app-browser" | "external-browser";

/**
 * Interaction semantics: the two items of the right-click menu are explicit complementary target choices, and only a left click takes the local/private-network heuristic.
 * Before, the menu's "Open" reused the left click default behavior, and for public links (such as Feishu docs) both items jumped to the system browser.
 */
export function resolveMessageLinkOpenTarget(input: {
  href: string;
  forceExternal?: boolean;
  forceInApp?: boolean;
}): MessageLinkOpenTarget {
  // When both flags are passed, forceExternal wins, so callers cannot compose an ambiguous state.
  if (input.forceExternal) {
    return "external-browser";
  }

  if (input.forceInApp) {
    return "app-browser";
  }

  return isLocalDevelopmentBrowserUrl(input.href) ? "app-browser" : "external-browser";
}

function shouldPreferHttpForSchemeLessUrl(parsed: URL, explicitPort: string | null): boolean {
  if (isLocalDevelopmentHost(parsed.hostname)) {
    return true;
  }

  if (explicitPort && explicitPort !== "443") {
    return true;
  }

  return false;
}

function inferBrowserUrl(input: string): string {
  const normalizedInput = normalizeBareIpv6LoopbackInput(input);
  const parsed = parseSchemeLessUrl(normalizedInput);
  const protocol =
    parsed && shouldPreferHttpForSchemeLessUrl(parsed, getSchemeLessExplicitPort(normalizedInput))
      ? "http"
      : "https";
  return normalizedInput.startsWith("//")
    ? `${protocol}:${normalizedInput}`
    : `${protocol}://${normalizedInput}`;
}

export function normalizeBrowserUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  // The address bar used to prepend https:// to all protocol-less input, so localhost,
  // 127.0.0.1, and common dev ports could not be opened directly. Here, following browser address bar habits, local/private-network/with-port addresses are recognized first
  // and default to HTTP; public domains still keep HTTPS first.
  if (hasDisallowedExplicitProtocol(trimmed)) {
    return null;
  }

  const url = hasAllowedExplicitProtocol(trimmed) ? trimmed : inferBrowserUrl(trimmed);
  return isAllowedBrowserUrl(url) ? url : null;
}

/**
 * Item 30: address bar input that is not a full URL.
 * - full URL / bare domain / localhost / IP / host:port: as before (normalizeBrowserUrl)
 * - one plain word ("youtube"): a web search (v116: never add .com)
 * - anything else (spaces, not a host): a web search with the engine chosen in Settings
 * Dangerous schemes (javascript:, etc.) are still refused, never searched.
 */
export function resolveBrowserInput(input: string, searchUrlTemplate: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }
  if (hasDisallowedExplicitProtocol(trimmed)) {
    return null;
  }
  if (hasAllowedExplicitProtocol(trimmed)) {
    return normalizeBrowserUrl(trimmed);
  }
  const search = () => searchUrlTemplate.replace("%s", encodeURIComponent(trimmed));
  if (/\s/.test(trimmed)) {
    return search();
  }
  // v116 item 33: never add ".com". A single word is a search, like a real browser. "localhost" is still an address.
  if (isLocalhostName(trimmed.toLowerCase())) {
    return normalizeBrowserUrl(trimmed) ?? search();
  }
  if (/^\d+$/.test(trimmed)) {
    return search();
  }
  const parsed = parseSchemeLessUrl(trimmed);
  const looksLikeHost =
    parsed !== null &&
    (parsed.hostname.includes(".") ||
      parsed.hostname.startsWith("[") ||
      isLocalDevelopmentHost(parsed.hostname) ||
      getSchemeLessExplicitPort(trimmed) !== null);
  if (looksLikeHost) {
    return normalizeBrowserUrl(trimmed) ?? search();
  }
  return search();
}

export function displayBrowserUrl(url: string): string {
  return url === DEFAULT_BROWSER_URL ? "" : browserPreviewSourceUrl(url);
}
