import { contextBridge, ipcRenderer } from "electron";
import { PlatformChannels } from "@spark/shared";
import { installEmbeddedBrowserDesignBridge } from "./embeddedBrowserDesignBridge.js";
import { installEmbeddedBrowserWheelForwarding } from "./embeddedBrowserWheel.js";

const BRIDGE_KEY = "__zcodeEmbeddedBrowserJavaScriptDialog__";

if (typeof window !== "undefined") {
  installEmbeddedBrowserWheelForwarding(window, (channel, payload) => {
    ipcRenderer.sendToHost(channel, payload);
  });
  installEmbeddedBrowserDesignBridge(window, (channel, payload) => {
    ipcRenderer.sendToHost(channel, payload);
  });
}

interface DialogBridgeResult {
  handled: boolean;
  value?: boolean;
}

contextBridge.exposeInMainWorld(BRIDGE_KEY, {
  show(type: "alert" | "confirm", message: string): DialogBridgeResult {
    try {
      const result = ipcRenderer.sendSync(PlatformChannels.EmbeddedBrowserJavaScriptDialog, {
        type,
        message,
      }) as unknown;
      if (typeof result !== "object" || result === null) return { handled: false };
      const candidate = result as Partial<DialogBridgeResult>;
      if (candidate.handled !== true) return { handled: false };
      return {
        handled: true,
        ...(typeof candidate.value === "boolean" ? { value: candidate.value } : {}),
      };
    } catch {
      // Fall back to the Chromium native API when Main is unavailable; web page dialogs must not be swallowed.
      return { handled: false };
    }
  },
});

contextBridge.executeInMainWorld({
  func: (bridgeKey: string) => {
    type Bridge = {
      show: (type: "alert" | "confirm", message: string) => DialogBridgeResult;
    };
    const bridge = (window as unknown as Record<string, Bridge | undefined>)[bridgeKey];
    if (!bridge) return;

    const installedConfirmByWindow = new WeakMap<Window, Window["confirm"]>();
    const observedFrames = new WeakSet<HTMLIFrameElement>();

    const installInWindow = (target: Window): void => {
      try {
        if (installedConfirmByWindow.get(target) === target.confirm) return;
        const nativeAlert = target.alert.bind(target);
        const nativeConfirm = target.confirm.bind(target);
        target.alert = (message?: unknown): void => {
          const text = message === undefined ? "" : String(message);
          const result = bridge.show("alert", text);
          if (!result.handled) nativeAlert(text);
        };
        const wrappedConfirm = (message?: string): boolean => {
          const text = message === undefined ? "" : String(message);
          const result = bridge.show("confirm", text);
          return result.handled ? result.value === true : nativeConfirm(text);
        };
        target.confirm = wrappedConfirm;
        installedConfirmByWindow.set(target, wrappedConfirm);
      } catch {
        // A cross-origin frame does not allow the host to read Window; it will load the same preload itself on a real navigation.
      }
    };

    const installFrameTree = (target: Window): void => {
      installInWindow(target);
      try {
        for (const frame of target.document.querySelectorAll("iframe")) {
          if (!observedFrames.has(frame)) {
            observedFrames.add(frame);
            frame.addEventListener(
              "load",
              () => {
                if (frame.contentWindow) installFrameTree(frame.contentWindow);
              },
              true,
            );
          }
          if (frame.contentWindow) installFrameTree(frame.contentWindow);
        }
      } catch {
        // The frame tree of a cross-origin document is handled by that frame's own preload.
      }
    };

    installFrameTree(window);
    const observeFrames = (): void => {
      installFrameTree(window);
      const root = window.document?.documentElement;
      if (!root) return;
      // An inheriting about:blank iframe without src does no document-level navigation, and Electron does not
      // run the preload for it separately; after the page insertion listener fires, install the same wrapper from the same-origin parent frame.
      new window.MutationObserver(() => installFrameTree(window)).observe(root, {
        childList: true,
        subtree: true,
      });
    };
    if (window.document?.documentElement) observeFrames();
    else window.addEventListener?.("DOMContentLoaded", observeFrames, { once: true });
  },
  args: [BRIDGE_KEY],
});

/**
 * Electron's Notification.permission getter does not consult the session permission handler
 * and always returns denied (an official Feature Request for a renderer override is pending), leaving pages
 * "granted but shown as not granted". Here we override in the main world over the same channel as JS Dialog:
 * present initially as undecided (default), and requestPermission's real result writes state back.
 * new Notification's display behavior is still judged inside Chromium, unaffected by this override.
 */
contextBridge.executeInMainWorld({
  func: () => {
    try {
      if (typeof Notification === "undefined") return;
      let permissionState: NotificationPermission = "default";
      const nativeRequestPermission = Notification.requestPermission;
      const wrappedRequestPermission = function (
        this: typeof Notification,
        deprecatedCallback?: NotificationPermissionCallback | undefined,
      ): Promise<NotificationPermission> {
        const settled = Promise.resolve(nativeRequestPermission.call(Notification)).then(
          (status: NotificationPermission) => {
            permissionState = status;
            return status;
          },
        );
        if (typeof deprecatedCallback === "function") {
          void settled.then(
            (status) => deprecatedCallback(status),
            () => undefined,
          );
        }
        return settled;
      };
      Notification.requestPermission = wrappedRequestPermission;
      Object.defineProperty(Notification, "permission", {
        get: () => permissionState,
        configurable: true,
      });
    } catch {
      // Page scripts may have locked Notification; keep the native behavior.
    }
  },
  args: [],
});
