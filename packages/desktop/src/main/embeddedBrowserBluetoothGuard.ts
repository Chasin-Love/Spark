import type { WebContents } from "electron";
import type { EmbeddedBrowserPermissionDeviceOption } from "@spark/shared";
import {
  EMBEDDED_BROWSER_PERMISSION_LOG_TAG as LOG_TAG,
  originFromUrl,
  type EmbeddedBrowserDevicePickerSession,
} from "./embeddedBrowserPermissionPolicy.js";
import { readDeviceOptions } from "./embeddedBrowserDeviceOptions.js";

/**
 * The Bluetooth device-selection event hangs on the guest's WebContents rather than Session (Electron 41 API distribution),
 * so it must be installed one by one in did-attach-webview's browser guest branch; an empty string cancels the request.
 * The log parameter takes the host's available log function (windowChrome's logger only has warn, and this trace also goes down via warn).
 * With options.devicePicker injected, the device picker dialog runs; absent, the request is canceled (blocking Electron's default silent grant).
 */
export function installEmbeddedBrowserBluetoothDeviceGuard(
  guestWebContents: Pick<WebContents, "getURL" | "id" | "on">,
  log: (...args: unknown[]) => void = console.info,
  options: {
    devicePicker?: (input: {
      origin: string;
      permission: string;
      devices: EmbeddedBrowserPermissionDeviceOption[];
      hostWebContentsId?: number;
      guestWebContentsId?: number;
    }) => EmbeddedBrowserDevicePickerSession;
    hostWebContentsId?: number;
  } = {},
): void {
  // During a Bluetooth scan Chromium fires select-bluetooth-device several times in a row (progressively discovering devices),
  // and the same request opens only one dialog before the callback settles; later fires hot-update the device list.
  let session: EmbeddedBrowserDevicePickerSession | null = null;
  guestWebContents.on(
    "select-bluetooth-device",
    (event: unknown, devices: unknown, callback: (deviceId: string) => void) => {
      // Consistent with hid/usb/serial: prevent the default cancel and wait for the user's choice (Chromium's default behavior
      // is to terminate the page request as "not selected" immediately after the event fires).
      (event as { preventDefault?: () => void }).preventDefault?.();
      if (!options.devicePicker) {
        log(`${LOG_TAG} decision=denied`, {
          permission: "select-bluetooth-device",
          source: "device-picker",
        });
        callback("");
        return;
      }
      // event.sender gets no reliable URL on a webview guest (measured origin=unknown), so use the guest itself instead.
      const origin = originFromUrl(guestWebContents.getURL());
      const deviceOptions = readDeviceOptions(devices);
      if (session) {
        log(`${LOG_TAG} device list updated`, {
          permission: "select-bluetooth-device",
          origin,
          deviceCount: deviceOptions.length,
        });
        session.updateDevices(deviceOptions);
        return;
      }
      try {
        session = options.devicePicker({
          origin,
          permission: "select-bluetooth-device",
          devices: deviceOptions,
          ...(options.hostWebContentsId !== undefined
            ? { hostWebContentsId: options.hostWebContentsId }
            : {}),
          guestWebContentsId: guestWebContents.id,
        });
      } catch (error) {
        log(`${LOG_TAG} decision=denied`, {
          permission: "select-bluetooth-device",
          origin,
          source: "device-picker",
          error: String(error),
        });
        callback("");
        return;
      }
      log(`${LOG_TAG} device picker opened`, {
        permission: "select-bluetooth-device",
        origin,
        deviceCount: deviceOptions.length,
      });
      void session.result.then(
        (picked) => {
          session = null;
          log(`${LOG_TAG} decision=${picked ? "granted" : "denied"}`, {
            permission: "select-bluetooth-device",
            origin,
            source: "device-picker",
          });
          callback(picked?.deviceId ?? "");
        },
        (error: unknown) => {
          session = null;
          log(`${LOG_TAG} decision=denied`, {
            permission: "select-bluetooth-device",
            origin,
            source: "device-picker",
            error: String(error),
          });
          callback("");
        },
      );
    },
  );
}
