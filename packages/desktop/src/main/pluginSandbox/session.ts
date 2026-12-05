import { webContents, type Session } from "electron";
import type { PluginSandboxRegistryPort } from "./contract.js";
import type { PluginSandboxPermissionGate } from "./permissionGate.js";
import {
  applyDesktopSessionNetworkPolicy,
  type DesktopNetworkPolicySettings,
} from "../desktopNetworkPolicy.js";
import { createGenUiVendorResources, resolveGenUiVendorRedirect } from "./genUiVendor.js";
import {
  createPluginSandboxProtocolHandler,
  installPluginSandboxProtocol,
  parsePluginSandboxUrl,
  type PluginSandboxAssetSource,
  type PluginSandboxInitialTheme,
} from "./protocol.js";

const preparedSessions = new WeakSet<Session>();

/**
 * One persistent partition per trusted App identity (shared by multiple sandboxes). On first use, lock the partition session down:
 * install the protocol handler, hand permissions to the gate (anything undeclared is denied), block downloads, proxy direct.
 * desktopNetworkPolicy covers defaultSession, auto-updater and the embedded-browser partition; the sandbox session must set its own.
 */
export function preparePluginSandboxSession(input: {
  session: Session;
  registry: PluginSandboxRegistryPort;
  assets: PluginSandboxAssetSource;
  /** By default (unit tests / gate not installed) all permissions are denied. */
  permissions?: PluginSandboxPermissionGate;
  /** Passed through to the protocol handler: the app theme preset when delivering the plugin document. */
  resolveInitialTheme?: () => PluginSandboxInitialTheme;
  logger?: { warn: (...args: unknown[]) => void; info?: (...args: unknown[]) => void };
  /** The settings page proxy / custom CA; when given, the sandbox egress matches the default session, otherwise it stays direct. */
  resolveNetworkSettings?: () => Promise<DesktopNetworkPolicySettings> | DesktopNetworkPolicySettings;
}): void {
  const { session } = input;
  if (preparedSessions.has(session)) return;
  preparedSessions.add(session);
  const vendorResources = createGenUiVendorResources(input.assets.aliasDir);
  installPluginSandboxProtocol(
    session.protocol,
    createPluginSandboxProtocolHandler({
      registry: input.registry,
      assets: input.assets,
      vendorResources,
      ...(input.resolveInitialTheme ? { resolveInitialTheme: input.resolveInitialTheme } : {}),
      ...(input.logger ? { logger: input.logger } : {}),
    }),
  );
  // A stable origin must not grant cross-instance resource access; cross-validate with the actual guest Electron provides and the path registration.
  session.webRequest.onBeforeRequest(
    { urls: ["spark-sandbox://*/*", "https://*/*"] },
    (details, callback) => {
      const target = parsePluginSandboxUrl(details.url);
      const guest =
        details.webContentsId === undefined ? undefined : webContents.fromId(details.webContentsId);
      const shell = guest && parsePluginSandboxUrl(guest.getURL());
      const url = new URL(details.url);
      if (url.protocol === "https:") {
        if (details.resourceType !== "script" || shell?.kind !== "shell") {
          callback({});
          return;
        }
        // Rewrite the source only for the actual Gen UI guest's fixed scripts; post-redirect instance requests still go through the ownership check below.
        void resolveGenUiVendorRedirect(
          details.url,
          input.registry.get(shell.sandboxId),
          vendorResources,
        ).then(
          (redirectURL) => callback(redirectURL ? { redirectURL } : {}),
          () => {
            input.logger?.warn("[plugin-sandbox] Gen UI vendor manifest unavailable");
            callback({ cancel: true });
          },
        );
        return;
      }
      // The shell's packaged / dev absolute resource URLs redirect to the same guest's instance path, keeping the top-level site stable.
      if (!target && shell?.kind === "shell") {
        const record = input.registry.get(shell.sandboxId);
        if (record && url.hostname === `shell-${record.instance.appIdentity}`) {
          callback({
            redirectURL: `${url.protocol}//${url.host}/instance/${record.sandboxId}${url.pathname}${url.search}`,
          });
          return;
        }
      }
      if (target?.kind === "shell") {
        const record = input.registry.get(target.sandboxId);
        // The first main document is already bound by will-attach; later resources must still belong to this actual guest.
        const initial =
          details.resourceType === "mainFrame" && (!shell || shell.sandboxId === target.sandboxId);
        callback({
          cancel:
            !record ||
            url.hostname !== `shell-${record.instance.appIdentity}` ||
            (!initial && shell?.sandboxId !== target.sandboxId),
        });
        return;
      }
      const record = target && input.registry.get(target.sandboxId);
      callback({
        cancel:
          !record ||
          !shell ||
          shell.kind !== "shell" ||
          shell.sandboxId !== record.sandboxId ||
          url.hostname !== `plugin-${record.instance.appIdentity}`,
      });
    },
  );
  const gate = input.permissions;
  session.setPermissionRequestHandler((guest, permission, callback, details) => {
    if (!gate) {
      input.logger?.warn(`[plugin-sandbox] permission blocked: ${permission}`);
      callback(false);
      return;
    }
    const guestUrl = guest.getURL();
    const frame = guest.mainFrame.frames.find((child) => child.url === details.requestingUrl);
    const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes;
    void gate
      .request({
        permission,
        guestUrl,
        isCurrent: () =>
          !guest.isDestroyed() &&
          guest.getURL() === guestUrl &&
          Boolean(frame && !frame.detached && guest.mainFrame.frames.includes(frame)),
        requestingUrl: details.requestingUrl,
        ...(mediaTypes ? { mediaTypes } : {}),
      })
      .then(callback, (error: unknown) => {
        input.logger?.warn(`[plugin-sandbox] permission request failed: ${String(error)}`);
        callback(false);
      });
  });
  session.setPermissionCheckHandler((guest, permission, requestingOrigin, details) => {
    if (!gate) return false;
    const mediaType = (details as { mediaType?: string }).mediaType;
    return gate.check({
      guestUrl: guest?.getURL(),
      permission,
      requestingOrigin,
      ...(mediaType ? { mediaType } : {}),
    });
  });
  session.on("will-download", (event) => {
    event.preventDefault();
    input.logger?.warn("[plugin-sandbox] download blocked");
  });
  void session.setProxy({ mode: "direct" }).catch(() => undefined);
  // Spark: users behind a proxy or a corporate CA must get the same network path here as in the app.
  if (input.resolveNetworkSettings) {
    const logger = {
      info: (...args: unknown[]) => input.logger?.info?.(...args),
      warn: (...args: unknown[]) => input.logger?.warn(...args),
    };
    void Promise.resolve(input.resolveNetworkSettings())
      .then((settings) =>
        applyDesktopSessionNetworkPolicy(session, settings, logger, {
          name: "plugin-sandbox",
          allowInsecureCertificates: false,
          fallbackProxyMode: "direct",
        }),
      )
      .catch((error) => input.logger?.warn("[plugin-sandbox] network policy apply failed", error));
  }
}
