import type {
  McpAppCspRelaxations,
  McpAppsResourcePermission,
  McpToolUiCsp,
} from "@spark/shared/mcp-apps";
import { normalizeCspOrigin } from "@spark/shared/mcp-apps";
import { buildPluginSandboxShellUrl } from "./contract.js";

/**
 * The App iframe's CSP: by default strictly per the MCP Apps spec block (`default-src 'none'; script-src 'self' 'unsafe-inline'; ...`),
 * and the four domain kinds allow only origins the resource declares in `_meta.ui.csp` (the spec says undeclared domains MUST NOT be allowed).
 * inline script / style must be allowed - MCP Apps HTML resources commonly inline scripts, and the isolation boundary is a separate partition + separate origin +
 * iframe sandbox, not a ban on inlining.
 *
 * The only differences from the spec defaults are non-domain sources: `script-src` adds `blob: data:` (single-file bundlers inline worker / dynamic-import chunks
 * as data: URLs, as the official pdf-server example's pdf.js worker does; with 'unsafe-inline' already present this adds no capability,
 * and the official reference host basic-host allows it too), `blob:` (canvas export / worker), `font-src 'self' data:` (the spec default has no
 * font-src, so default-src 'none' would block even embedded fonts). `'unsafe-eval'` / `'wasm-unsafe-eval'` are not allowed by default: resources needing
 * eval / WebAssembly (like OpenPencil's kiwi schema compilation and CanvasKit) declare it in the resource `_meta["zcode/csp"]`.
 */
export function buildPluginSandboxCsp(input: {
  csp?: McpToolUiCsp;
  cspRelaxations?: McpAppCspRelaxations;
  sandboxId: string;
  appIdentity: string;
}): string {
  const resource = normalizeOrigins(input.csp?.resourceDomains);
  const connect = normalizeOrigins(input.csp?.connectDomains);
  const frame = normalizeOrigins(input.csp?.frameDomains);
  const baseUri = normalizeOrigins(input.csp?.baseUriDomains);
  if (!PLUGIN_SANDBOX_CSP_HOST_SAFE_ID.test(input.sandboxId)) {
    // See the registry createId comment: illegal characters would silently turn frame-ancestors into 'none', so reject outright rather than emit a bad header.
    throw new Error(`plugin sandbox id is not CSP host-safe: ${input.sandboxId}`);
  }
  const shellUrl = new URL(buildPluginSandboxShellUrl(input.sandboxId, input.appIdentity));
  const shellOrigin = `${shellUrl.protocol}//${shellUrl.host}`;
  const scriptSources = [
    "'self'",
    "'unsafe-inline'",
    "blob:",
    "data:",
    ...(input.cspRelaxations?.unsafeEval ? ["'unsafe-eval'"] : []),
    ...(input.cspRelaxations?.wasmUnsafeEval ? ["'wasm-unsafe-eval'"] : []),
    ...resource,
  ];
  return [
    "default-src 'none'",
    `script-src ${scriptSources.join(" ")}`,
    `style-src ${["'self'", "'unsafe-inline'", ...resource].join(" ")}`,
    `img-src ${["'self'", "data:", "blob:", ...resource].join(" ")}`,
    `media-src ${["'self'", "data:", "blob:", ...resource].join(" ")}`,
    `font-src ${["'self'", "data:", ...resource].join(" ")}`,
    `connect-src ${connect.length > 0 ? connect.join(" ") : "'none'"}`,
    `frame-src ${frame.length > 0 ? frame.join(" ") : "'none'"}`,
    `base-uri ${["'self'", ...baseUri].join(" ")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    `frame-ancestors ${shellOrigin}`,
    "form-action 'none'",
  ].join("; ");
}

/** The host character set of a CSP host-source (ALPHA / DIGIT / "-"). */
export const PLUGIN_SANDBOX_CSP_HOST_SAFE_ID = /^[A-Za-z0-9-]+$/;

/** The trusted shell loads only packaged assets and never goes online. */
export const PLUGIN_SANDBOX_SHELL_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "frame-src zcode-sandbox:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'self'",
].join("; ");

export const PLUGIN_SANDBOX_PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "display-capture=()",
  "payment=()",
  "usb=()",
  "clipboard-read=()",
].join(", ");

/**
 * Relax Permissions-Policy per resource declaration: the shell document uses `*` for declared features (it only embeds this sandbox's plugin iframe,
 * and Chromium may not accept a custom scheme's origin string), the plugin document uses `(self)`; anything undeclared is always `()`.
 */
export function buildPluginSandboxPermissionsPolicy(
  permissions: readonly McpAppsResourcePermission[] | undefined,
  document: "shell" | "plugin",
): string {
  const granted = new Set(permissions ?? []);
  const allow = document === "shell" ? "*" : "(self)";
  return [
    `camera=${granted.has("camera") ? allow : "()"}`,
    `microphone=${granted.has("microphone") ? allow : "()"}`,
    `geolocation=${granted.has("geolocation") ? allow : "()"}`,
    "display-capture=()",
    "payment=()",
    "usb=()",
    "clipboard-read=()",
  ].join(", ");
}

function normalizeOrigins(list: string[] | undefined): string[] {
  if (!list) return [];
  const origins = list
    .map(normalizeCspOrigin)
    .filter((origin): origin is string => origin !== null);
  return [...new Set(origins)];
}
