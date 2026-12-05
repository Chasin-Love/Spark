import type { WebContents } from "electron";

/**
 * autoInject runs executeJavaScript init only at dom-ready, and in Vite scenarios window.load often finishes earlier,
 * so perf-collector's onLoad/sendPerf never runs (webvitals can still report, hence perf=0 in beforeReport).
 * Re-emit load after did-finish-load and dom-ready, and wait for RumSDK to be ready.
 */
export const ARMS_BROWSER_PERF_LOAD_NUDGE_SCRIPT = `(function () {
  function dispatchLoad() {
    try {
      window.dispatchEvent(new Event("load"));
    } catch (e) {}
  }
  function tryNudge(attempt) {
    if (typeof window.RumSDK !== "undefined" && window.RumSDK.default) {
      if (document.readyState === "complete") {
        dispatchLoad();
      }
      return;
    }
    if (attempt < 80) {
      setTimeout(function () {
        tryNudge(attempt + 1);
      }, 25);
    }
  }
  if (document.readyState === "complete") {
    tryNudge(0);
  } else {
    window.addEventListener(
      "load",
      function () {
        tryNudge(0);
      },
      { once: true }
    );
  }
})();`;

export function scheduleArmsBrowserPerfLoadNudge(webContents: WebContents): void {
  const nudge = (): void => {
    if (webContents.isDestroyed()) {
      return;
    }
    void webContents.executeJavaScript(ARMS_BROWSER_PERF_LOAD_NUDGE_SCRIPT, true).catch(() => {
      // Ignore when this is not the main window or injection fails
    });
  };

  webContents.on("did-finish-load", nudge);
  // Mounted on dom-ready together with the SDK autoInject, delayed one tick to wait for RumSDK.default.init to finish.
  webContents.on("dom-ready", () => {
    setTimeout(nudge, 0);
    setTimeout(nudge, 150);
  });
}
