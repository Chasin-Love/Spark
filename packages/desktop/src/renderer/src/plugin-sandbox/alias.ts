import { App, LATEST_PROTOCOL_VERSION, PostMessageTransport } from "@modelcontextprotocol/ext-apps";
import { SPARK_GLOBALS_EVENT, createPluginSandboxAliasRuntime } from "./aliasRuntime.js";
import { OPENAI_SET_GLOBALS_EVENT } from "./openaiAlias.js";

/**
 * The `window.zcode` / `window.openai` aliases injected at the top of plugin HTML (packed as an IIFE to out/plugin-sandbox/plugin-sandbox-alias.js).
 * A thin wrapper over the official `App`: talks only to the parent window (the trusted relay shell, origin shell-<id>); lazily connected,
 * so a page building its own official `App` does not get an extra ui/initialize from the alias.
 */
// No `declare global` Window extension here: the alias script shares tsconfig with the host renderer, and `spark?: unknown` would overwrite the host's typing of
// `window.zcode` (the preload bridge). Only defineProperty / `in` checks are used here; no type declaration is needed.

const app = new App(
  { name: "zcode-alias", version: "1" },
  {},
  // Pages using the alias call notifyIntrinsicHeight themselves; an automatic ResizeObserver would double-report against a page-built App.
  { autoResize: false },
);

const runtime = createPluginSandboxAliasRuntime({
  app,
  // Accept messages only from the relay shell (window.parent); the SDK's transport sends with "*", and origin is validated shell-side.
  transport: new PostMessageTransport(window.parent, window.parent),
  protocolVersion: LATEST_PROTOCOL_VERSION,
  onChange: (globals) => {
    window.dispatchEvent(new CustomEvent(SPARK_GLOBALS_EVENT));
    window.dispatchEvent(new CustomEvent(OPENAI_SET_GLOBALS_EVENT, { detail: { globals } }));
  },
});

// Receiving host JSON-RPC (responses / notifications) before the alias handshake = a page-built official App is already talking, and the alias no longer handshakes (see markForeignApp).
window.addEventListener("message", (event) => {
  if (runtime.connecting || event.source !== window.parent) return;
  const data = event.data as { jsonrpc?: unknown } | null;
  if (data && typeof data === "object" && data.jsonrpc === "2.0") runtime.markForeignApp();
});

Object.defineProperty(window, "spark", {
  value: runtime.zcode,
  writable: false,
  configurable: false,
  enumerable: true,
});
// LEGACY COMPAT (the only place `window.zcode` exists): old marketplace plugins built against the previous
// vendor alias still read `window.zcode`. New plugins must use `window.spark`. This alias is deleted once the
// installed-plugin base no longer needs it.
Object.defineProperty(window, "zcode", {
  value: runtime.zcode,
  writable: false,
  configurable: false,
  enumerable: true,
});
// If the page brings its own window.openai (e.g. a page-bundled polyfill), do not overwrite it.
if (!("openai" in window)) {
  Object.defineProperty(window, "openai", {
    value: runtime.openai,
    writable: false,
    configurable: false,
    enumerable: true,
  });
}
