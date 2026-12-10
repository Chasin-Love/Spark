import type { Session, Streams } from "electron";
import type { EmbeddedBrowserPermissionDeviceOption } from "@spark/shared";
import { readDeviceOptions } from "./embeddedBrowserDeviceOptions.js";
import {
  getEmbeddedBrowserSitePermission,
  initEmbeddedBrowserSitePermissions,
  writeEmbeddedBrowserSitePermission,
} from "./embeddedBrowserSitePermissions.js";

/**
 * The permission gate of the built-in browser partition (fix for CNVD "built-in browser unauthorized access", spec at
 * docs/browser-use/2026-10-08-embedded-browser-permission-governance-spec.md).
 *
 * An Electron session with no permission handler set auto-approves every permission request, letting a malicious page silently
 * get camera/microphone/clipboard/geolocation; with select-* events unlistened, device APIs also silently grant the
 * first matching device. This module registers default-deny request/check/device/displayMedia handlers for that partition:
 * a whitelist of harmless permissions passes, sensitive permissions go to the user via a product-level dialog, and the rest fail closed.
 *
 * Staged rollout: before the prompt is injected, sensitive permissions are all denied (the safe closed loop comes first); once the dialog layer lands,
 * the user's choice writes back to in-memory sessionAllow or the persistent store.
 */

export const EMBEDDED_BROWSER_SILENT_ALLOW_PERMISSIONS: ReadonlySet<string> = new Set([
  // Clipboard-write maps to a page's "copy" button, fullscreen/pointerLock to video fullscreen and interaction,
  // mediaKeySystem to DRM video playback: denying them would cause broad functional breakage and leaks no user data.
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
  "mediaKeySystem",
]);

const PROMPT_PERMISSIONS: ReadonlySet<string> = new Set([
  "media",
  "clipboard-read",
  "geolocation",
  "notifications",
  "midi",
  "midiSysex",
  "idle-detection",
  "speaker-selection",
  "window-management",
  "storage-access",
  "top-level-storage-access",
  "keyboardLock",
  "fileSystem",
]);

/** Device-class permissions among the check handler's enums: passed through to the select-* chooser (see the check handler comment). */
const DEVICE_CHECK_PERMISSIONS: ReadonlySet<string> = new Set(["usb", "hid", "serial"]);

export type EmbeddedBrowserPermissionPromptAction =
  | "allow-always"
  | "allow-session"
  | "block-always"
  | "dismiss";

export interface EmbeddedBrowserPermissionPromptRequest {
  origin: string;
  permission: string;
  mediaTypes?: readonly string[];
  /** The host renderer webContents id of the guest that triggered the request; the dialog routes to the right window from it. */
  hostWebContentsId?: number;
  /** The requesting guest's own webContents id; the renderer renders only in the owning tab from it. */
  guestWebContentsId?: number;
}

export interface EmbeddedBrowserSitePermissionRecord {
  [origin: string]: { [permission: string]: "allow" | "deny" };
}

export interface EmbeddedBrowserSitePermissionStore {
  load(): Promise<EmbeddedBrowserSitePermissionRecord>;
  persist(record: EmbeddedBrowserSitePermissionRecord): Promise<void>;
}

export interface EmbeddedBrowserPermissionLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

export type EmbeddedBrowserPermissionSession = Session;

export interface EmbeddedBrowserDevicePickerSession {
  result: Promise<{ deviceId: string } | null>;
  updateDevices(devices: EmbeddedBrowserPermissionDeviceOption[]): void;
}

export interface EmbeddedBrowserPermissionPolicyOptions {
  logger: EmbeddedBrowserPermissionLogger;
  /** Injected by the dialog layer (Step 2); when absent, sensitive permissions are all denied. */
  prompt?: (
    request: EmbeddedBrowserPermissionPromptRequest,
  ) => Promise<EmbeddedBrowserPermissionPromptAction>;
  /** Persistent per-site consent records (Step 2/3); when absent, decisions rely on memory only. */
  store?: EmbeddedBrowserSitePermissionStore;
  /**
   * Injected by the device picker (Step 2); returns a session handle: result settles the chosen deviceId
   * (null cancels), and updateDevices hot-updates the device list while the picker is open (Bluetooth scans /
   * USB enumeration fire select-* in bursts; one permission opens only one picker).
   * When absent, select-* always cancels (blocking Electron's default behavior of silently granting the first device).
   */
  devicePicker?: (input: {
    origin: string;
    permission: string;
    devices: EmbeddedBrowserPermissionDeviceOption[];
    hostWebContentsId?: number;
    guestWebContentsId?: number;
  }) => EmbeddedBrowserDevicePickerSession;
  /**
   * Injected by screen-share source selection (Step 2); the source list and callback semantics need desktopCapturer
   * context, so they are forwarded wholesale to the bridge, and policy keeps only logging and default denial.
   */
  onDisplayMediaRequest?: (input: { origin: string }, callback: (result: unknown) => void) => void;
}

export const EMBEDDED_BROWSER_PERMISSION_LOG_TAG = "[embedded-browser-permission]";
const LOG_TAG = EMBEDDED_BROWSER_PERMISSION_LOG_TAG;
const UNKNOWN_ORIGIN = "unknown";

export function originFromUrl(url: string | undefined): string {
  try {
    return new URL(url ?? "").origin;
  } catch {
    return UNKNOWN_ORIGIN;
  }
}

export async function applyEmbeddedBrowserPermissionPolicy(
  targetSession: EmbeddedBrowserPermissionSession,
  options: EmbeddedBrowserPermissionPolicyOptions,
): Promise<void> {
  const { logger } = options;

  // Site consent records stay resident in memory (the check handler reads them synchronously), with a dedicated manager handling load and persist;
  // the settings page's "site permissions" and "clear browser data" also go through the same manager, keeping the decision criteria consistent.
  await initEmbeddedBrowserSitePermissions({
    ...(options.store ? { store: options.store } : {}),
    logger,
  });

  const sessionAllow = new Map<string, Set<string>>();
  const inflight = new Map<string, Promise<EmbeddedBrowserPermissionPromptAction>>();

  const logDecision = (
    decision: "granted" | "denied",
    meta: Record<string, unknown>,
    warn = false,
  ): void => {
    const message = `${LOG_TAG} decision=${decision}`;
    if (warn) logger.warn(message, meta);
    else logger.info(message, meta);
  };

  targetSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // details is Electron's union of four PermissionRequest kinds (media carries mediaTypes, fileSystem
    // carries filePaths, etc.); read with as-needed assertions here, making no structural assumptions.
    const requestingUrl = (details as { requestingUrl?: string }).requestingUrl;
    const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes;
    const origin = originFromUrl(requestingUrl);
    // The guest's host renderer is the window the dialog should show in; non-webview scenarios fall back to the guest itself.
    const hostWebContentsId = webContents.hostWebContents?.id ?? webContents.id;
    const guestWebContentsId = webContents.id;

    if (EMBEDDED_BROWSER_SILENT_ALLOW_PERMISSIONS.has(permission)) {
      logDecision("granted", { permission, origin, source: "allowlist" });
      callback(true);
      return;
    }

    if (PROMPT_PERMISSIONS.has(permission)) {
      const persisted = getEmbeddedBrowserSitePermission(origin, permission);
      if (persisted === "allow" || persisted === "deny") {
        logDecision(persisted === "allow" ? "granted" : "denied", {
          permission,
          origin,
          source: "site-setting",
        });
        callback(persisted === "allow");
        return;
      }
      if (sessionAllow.get(origin)?.has(permission)) {
        logDecision("granted", { permission, origin, source: "session-allow" });
        callback(true);
        return;
      }
      if (!options.prompt) {
        logDecision("denied", { permission, origin, source: "default-deny" });
        callback(false);
        return;
      }
      // Concurrent requests of the same origin+permission share one dialog (the same inflight pattern as pluginSandbox permissionGate).
      const key = `${origin}|${permission}`;
      let flight = inflight.get(key);
      if (!flight) {
        flight = options
          .prompt({
            origin,
            permission,
            hostWebContentsId,
            guestWebContentsId,
            ...(mediaTypes ? { mediaTypes } : {}),
          })
          .finally(() => {
            inflight.delete(key);
          });
        inflight.set(key, flight);
      }
      void flight.then(
        (action) => {
          const granted = action === "allow-always" || action === "allow-session";
          logDecision(granted ? "granted" : "denied", {
            permission,
            origin,
            source: "user-prompt",
            action,
          });
          if (action === "allow-always") {
            void writeEmbeddedBrowserSitePermission(origin, permission, "allow");
          } else if (action === "allow-session") {
            const grantedSet = sessionAllow.get(origin) ?? new Set<string>();
            grantedSet.add(permission);
            sessionAllow.set(origin, grantedSet);
          } else if (action === "block-always") {
            void writeEmbeddedBrowserSitePermission(origin, permission, "deny");
          }
          callback(granted);
        },
        (error: unknown) => {
          logger.warn(`${LOG_TAG} permission prompt failed: ${String(error)}`);
          callback(false);
        },
      );
      return;
    }

    // openExternal is handled by the built-in browser's existing window-open routing; unrecognized permissions fail closed, preventing a future Electron
    // version's new enum from bypassing the whitelist.
    logDecision("denied", { permission, origin, source: "default-deny" }, true);
    callback(false);
  });

  targetSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (EMBEDDED_BROWSER_SILENT_ALLOW_PERMISSIONS.has(permission)) return true;
    // Device-class permission check: returning false measurably blocks requestDevice/requestPort dead at the
    // check layer (zero select-* logs, the page gets NotAllowedError), and the chooser never
    // triggers - the select-serial-port docs state explicitly that serial permission is managed by the check handler.
    // Pass through to the chooser for the same reason setDevicePermissionHandler is constant-true; device authorization is guarded
    // exclusively by the select-* listener (no selection, no grant). Bluetooth is not in the check enums and is unaffected.
    if (DEVICE_CHECK_PERMISSIONS.has(permission)) return true;
    if (!PROMPT_PERMISSIONS.has(permission)) return false;
    // An Electron check may pass a URL with a trailing slash or path; it must use the same origin key as request.
    const origin = originFromUrl(requestingOrigin);
    if (getEmbeddedBrowserSitePermission(origin, permission) === "allow") return true;
    return sessionAllow.get(origin)?.has(permission) === true;
  });

  // Measured semantics correction: setDevicePermissionHandler returning false blocks requestDevice dead outright
  // (NotAllowedError), and the select-* chooser never triggers (permission.site's USB/HID/Serial
  // requests once had no dialog and no select logs because of this). The real security gate is the select-* listener below:
  // only when unlistened does Electron silently grant the first device; we always register the listener in apply (asserted by unit tests),
  // so the handler's constant true only means "pass through to the chooser" and grants nothing.
  targetSession.setDevicePermissionHandler(() => true);

  targetSession.setDisplayMediaRequestHandler((request, callback) => {
    const frameUrl = (request as { frame?: { url?: string } }).frame?.url;
    const origin = originFromUrl(frameUrl);
    if (options.onDisplayMediaRequest) {
      // Source selection needs desktopCapturer context and Electron-specific callback semantics, so it is forwarded wholesale to the bridge.
      logDecision("granted", { permission: "display-capture", origin, source: "source-picker" });
      options.onDisplayMediaRequest({ origin }, (result) => callback(result as Streams));
      return;
    }
    logDecision("denied", { permission: "display-capture", origin, source: "default-deny" });
    callback({});
  });

  // When select-* events are unlistened, Electron silently grants the first matching device; registering the listener blocks that path.
  // Cancel semantics: hid/usb pass no argument, serial an empty string. With the device picker injected, the callback gets the user's chosen deviceId.
  const cancelArgFor = (permission: string): string | undefined =>
    permission === "select-hid-device" || permission === "select-usb-device" ? undefined : "";

  // Only one device picker per permission opens globally: select-* events fire in bursts during device discovery
  // (Bluetooth scans surface devices progressively, USB enumeration likewise), and later fires only hot-update the list; Chromium's semantics are
  // "repeated fires of the same request before the callback settles", so the callbacks carried by later fires are no longer invoked.
  const devicePickerSessions = new Map<string, EmbeddedBrowserDevicePickerSession>();

  const settleDeviceSelection = (
    permission: string,
    input: {
      origin: string;
      devices: EmbeddedBrowserPermissionDeviceOption[];
      hostWebContentsId?: number;
      guestWebContentsId?: number;
    },
    callback: (value?: string) => void,
  ): void => {
    const cancel = cancelArgFor(permission);
    if (!options.devicePicker) {
      logDecision("denied", { permission, origin: input.origin, source: "device-picker" });
      callback(cancel);
      return;
    }
    const existing = devicePickerSessions.get(permission);
    if (existing) {
      // Diagnosing Bluetooth/USB progressive enumeration: log the visible device count on hot updates (an empty list helps locate TCC permission problems)
      logger.info(`${LOG_TAG} device list updated`, {
        permission,
        origin: input.origin,
        deviceCount: input.devices.length,
      });
      existing.updateDevices(input.devices);
      return;
    }
    let session: EmbeddedBrowserDevicePickerSession;
    try {
      session = options.devicePicker({ ...input, permission });
    } catch (error) {
      logger.warn(`${LOG_TAG} device picker failed: ${String(error)}`);
      callback(cancel);
      return;
    }
    devicePickerSessions.set(permission, session);
    logger.info(`${LOG_TAG} device picker opened`, {
      permission,
      origin: input.origin,
      deviceCount: input.devices.length,
    });
    void session.result.then(
      (picked) => {
        devicePickerSessions.delete(permission);
        if (!picked) {
          logDecision("denied", { permission, origin: input.origin, source: "device-picker" });
          callback(cancel);
          return;
        }
        logDecision("granted", { permission, origin: input.origin, source: "device-picker" });
        callback(picked.deviceId);
      },
      (error: unknown) => {
        devicePickerSessions.delete(permission);
        logger.warn(`${LOG_TAG} device picker failed: ${String(error)}`);
        callback(cancel);
      },
    );
  };

  // hid/usb: (event, details { deviceList, frame }, callback)
  const handleFramedDeviceSelection = (permission: string) => {
    return (event: unknown, details: unknown, callback: (value?: string) => void) => {
      // The default behavior must be prevented, or Chromium cancels the page request as "no device selected"
      // immediately after the event fires and the async callback cannot take effect (control experiment: with preventDefault, a 4s async selection works).
      (event as { preventDefault?: () => void }).preventDefault?.();
      const frameUrl = (details as { frame?: { url?: string } | null })?.frame?.url;
      const deviceList = (details as { deviceList?: unknown })?.deviceList;
      settleDeviceSelection(
        permission,
        {
          origin: originFromUrl(frameUrl),
          devices: readDeviceOptions(deviceList),
        },
        callback,
      );
    };
  };
  targetSession.on("select-hid-device", handleFramedDeviceSelection("select-hid-device"));
  targetSession.on("select-usb-device", handleFramedDeviceSelection("select-usb-device"));

  // serial: (event, portList, webContents, callback(portId: string)); an empty string cancels
  targetSession.on(
    "select-serial-port",
    (
      event: unknown,
      portList: unknown,
      webContents: unknown,
      callback: (portId: string) => void,
    ) => {
      // Same as hid/usb: prevent the default cancel and wait for the user's choice.
      (event as { preventDefault?: () => void }).preventDefault?.();
      const contents = webContents as {
        hostWebContents?: { id?: number };
        id?: number;
        getURL?: () => string;
      } | null;
      const hostWebContentsId = contents?.hostWebContents?.id ?? contents?.id;
      settleDeviceSelection(
        "select-serial-port",
        {
          origin: originFromUrl(contents?.getURL?.()),
          devices: readDeviceOptions(portList),
          ...(hostWebContentsId !== undefined ? { hostWebContentsId } : {}),
        },
        (value) => callback(value ?? ""),
      );
    },
  );
}
