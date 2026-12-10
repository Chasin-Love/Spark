import { InternalChannels, PluginSandboxChannels } from "@spark/shared";
import { buildMcpAppsIframeAllow } from "@spark/shared/mcp-apps";
import type { WebContents, WebPreferences } from "electron";
import type { PluginSandboxRegistryPort } from "./contract.js";
import { PLUGIN_SANDBOX_SCHEME, buildPluginSandboxPluginOrigin } from "./contract.js";
import { parsePluginSandboxUrl } from "./protocol.js";

/** Whether `params.src` at will-attach-webview points at the plugin sandbox shell. */
export function isPluginSandboxSrc(src: string | undefined): boolean {
  return typeof src === "string" && src.startsWith(`${PLUGIN_SANDBOX_SCHEME}://`);
}

export type PluginSandboxGuestDecision =
  | { ok: true; sandboxId: string }
  | {
      ok: false;
      reason: "not-shell-url" | "unknown-sandbox" | "partition-mismatch" | "owner-mismatch";
    };

/**
 * Sandbox guest webPreferences hardening. Opposite of the built-in browser guest: do not restore allowpopups,
 * do not enable nodeIntegrationInSubFrames, turn off webviewTag, and require sandboxId / partition / owner to all match.
 */
export function configurePluginSandboxGuest(input: {
  webPreferences: WebPreferences;
  params: Record<string, string>;
  registry: PluginSandboxRegistryPort;
  ownerWebContentsId: number;
  preloadPath: string;
}): PluginSandboxGuestDecision {
  const target = parsePluginSandboxUrl(input.params.src ?? "");
  if (!target || target.kind !== "shell") return { ok: false, reason: "not-shell-url" };
  const record = input.registry.get(target.sandboxId);
  if (!record || input.params.src !== record.shellUrl)
    return { ok: false, reason: "unknown-sandbox" };
  if (input.params.partition !== record.partition)
    return { ok: false, reason: "partition-mismatch" };
  if (record.ownerWebContentsId !== input.ownerWebContentsId) {
    return { ok: false, reason: "owner-mismatch" };
  }

  input.webPreferences.preload = input.preloadPath;
  input.webPreferences.contextIsolation = true;
  input.webPreferences.sandbox = true;
  input.webPreferences.webSecurity = true;
  input.webPreferences.nodeIntegration = false;
  input.webPreferences.nodeIntegrationInSubFrames = false;
  input.webPreferences.webviewTag = false;
  input.webPreferences.plugins = false;
  input.webPreferences.disableDialogs = true;
  input.webPreferences.allowRunningInsecureContent = false;
  delete input.params.preload;
  delete input.params.nodeintegration;
  delete input.params.nodeintegrationinsubframes;
  delete input.params.disablewebsecurity;
  delete input.params.allowpopups;
  delete input.params.webpreferences;
  return { ok: true, sandboxId: target.sandboxId };
}

export interface PluginSandboxMessageChannel {
  port1: PluginSandboxMessagePort;
  port2: PluginSandboxMessagePort;
}
export interface PluginSandboxMessagePort {
  close(): void;
}

export interface AttachPluginSandboxGuestInput {
  guest: Pick<WebContents, "on" | "once" | "setWindowOpenHandler" | "postMessage" | "isDestroyed">;
  hostWebContents: Pick<WebContents, "postMessage" | "isDestroyed">;
  registry: PluginSandboxRegistryPort;
  sandboxId: string;
  createMessageChannel: () => PluginSandboxMessageChannel;
  logger?: {
    warn: (...args: unknown[]) => void;
    info?: (...args: unknown[]) => void;
    debug?: (...args: unknown[]) => void;
  };
}

/**
 * The guest policy after did-attach-webview: deny all popups, allow navigation only within the same sandbox origin,
 * build one MessageChannel after dom-ready (running raw JSON-RPC over it), give port1 to the guest (handed to the relay shell via preload),
 * and port2 to the host renderer's AppBridge; input-event records the user gesture (before-input-event covers only the keyboard - mouse clicks do not fire it).
 */
export function attachPluginSandboxGuest(input: AttachPluginSandboxGuestInput): () => void {
  const record = input.registry.get(input.sandboxId);
  if (!record) {
    input.logger?.warn(`[plugin-sandbox] attach for unknown sandbox ${input.sandboxId}`);
    return () => {};
  }
  const shellOrigin = `${new URL(record.shellUrl).protocol}//${new URL(record.shellUrl).host}`;
  const pluginOrigin = buildPluginSandboxPluginOrigin(record.instance.appIdentity);
  const allowedOrigins = new Set([shellOrigin, pluginOrigin]);
  let initialized = false;
  let pluginLoaded = false;
  const openPorts: PluginSandboxMessagePort[] = [];

  // H14: pin on attach, unpin on guest destroy / host detach (decremented only once); live instances are not evicted by TTL / capacity.
  input.registry.pin(input.sandboxId);
  let pinned = true;
  const unpin = () => {
    if (!pinned) return;
    pinned = false;
    input.registry.unpin(input.sandboxId);
  };
  input.guest.once("destroyed", unpin);

  input.guest.setWindowOpenHandler(() => ({ action: "deny" }));
  input.guest.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url, allowedOrigins)) {
      event.preventDefault();
      input.logger?.warn(`[plugin-sandbox] blocked navigation ${url}`);
    }
  });
  input.guest.on("will-frame-navigate", (event) => {
    const details = event as unknown as { url?: string; isMainFrame?: boolean };
    if (details.url && !isAllowedNavigation(details.url, allowedOrigins)) {
      event.preventDefault();
    }
  });
  // The guest console forwards to the main log: CSP denials and script errors inside the sandbox would otherwise be visible nowhere.
  input.guest.on("console-message", (event: unknown, ...legacy: unknown[]) => {
    const detail = event as { level?: unknown; message?: unknown } | undefined;
    const level = detail?.level ?? legacy[0];
    const message = detail?.message ?? legacy[1];
    const line = `[plugin-sandbox] guest console(${String(level)}): ${String(message)}`;
    // The SDK's per-message protocol logs belong to debug and must not be promoted to production info written continuously.
    if (level === "debug" || level === 0) input.logger?.debug?.(line);
    else if (level === "error" || level === 3) input.logger?.warn(line);
    else input.logger?.info?.(line);
  });
  // Any frame load failure logs warn (with error code and URL): when a plugin page is blank, this distinguishes intercepted, 404 and network errors.
  input.guest.on(
    "did-fail-load",
    (
      _event,
      errorCode: number,
      errorDescription: string,
      validatedUrl: string,
      isMainFrame: boolean,
    ) => {
      input.logger?.warn(
        `[plugin-sandbox] did-fail-load code=${errorCode} ${errorDescription} url=${validatedUrl} mainFrame=${String(isMainFrame)}`,
      );
    },
  );
  input.guest.on(
    "did-frame-navigate",
    (
      _event,
      url: string,
      httpResponseCode: number,
      httpStatusText: string,
      isMainFrame: boolean,
    ) => {
      if (!isMainFrame && url.startsWith(pluginOrigin + "/")) pluginLoaded = true;
      input.logger?.info?.(
        `[plugin-sandbox] did-frame-navigate ${url} ${httpResponseCode} ${httpStatusText} mainFrame=${String(isMainFrame)}`,
      );
    },
  );
  input.guest.on("input-event", (_event, inputEvent) => {
    if (
      inputEvent.type === "mouseDown" ||
      inputEvent.type === "keyDown" ||
      inputEvent.type === "rawKeyDown"
    ) {
      input.registry.markUserGesture(input.sandboxId);
    }
  });
  // A page-initiated reload must not inherit the previous document's browser grants or MessagePort. Sub-frame navigations inside the plugin document (srcdoc / about:blank
  // previews etc.) touch neither ports nor grants; only a re-navigation of the shell's direct child frame (the plugin frame itself) revokes the registration.
  input.guest.on("did-start-navigation", (event) => {
    if (
      !event.isSameDocument &&
      ((initialized && event.isMainFrame) ||
        (pluginLoaded && !event.isMainFrame && isPluginFrameNavigation(event)))
    ) {
      input.registry.dispose(record.sandboxId, record.initId);
    }
  });
  input.guest.once("dom-ready", () => {
    const current = input.registry.get(input.sandboxId);
    if (!current || input.guest.isDestroyed() || input.hostWebContents.isDestroyed()) return;
    initialized = true;
    const channel = input.createMessageChannel();
    openPorts.push(channel.port1, channel.port2);
    const payload = { sandboxId: current.sandboxId, initId: current.initId };
    // The host renderer first, then the guest: the renderer registers the initId first, so the shell's init cannot be dropped for the host not being ready when it arrives.
    input.hostWebContents.postMessage(InternalChannels.PluginSandboxPorts, payload, [
      channel.port2,
    ] as never);
    // Resource-declared permissions -> the plugin iframe's `allow` (through which the shell delegates Permissions Policy to the cross-origin iframe).
    input.guest.postMessage(
      PluginSandboxChannels.Init,
      { ...payload, allow: buildMcpAppsIframeAllow(current.permissions) },
      [channel.port1] as never,
    );
  });

  return () => {
    unpin();
    for (const port of openPorts) port.close();
    openPorts.length = 0;
  };
}

/**
 * Whether a non-main-frame navigation happened on the plugin frame itself (the shell main frame's direct child).
 * Electron may give a null frame after it has navigated away or been destroyed; when the level cannot be judged, treat it as the plugin frame, keeping the revoke semantics.
 */
export function isPluginFrameNavigation(event: {
  frame?: { parent: { parent: unknown } | null } | null;
}): boolean {
  const parent = event.frame?.parent;
  return !parent || parent.parent === null;
}

function isAllowedNavigation(url: string, allowedOrigins: Set<string>): boolean {
  try {
    const parsed = new URL(url);
    return allowedOrigins.has(`${parsed.protocol}//${parsed.host}`);
  } catch {
    return false;
  }
}
