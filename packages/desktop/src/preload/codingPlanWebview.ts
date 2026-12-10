import { contextBridge, ipcRenderer } from "electron";
import {
  CodingPlanWebviewChannels,
  isTrustedCodingPlanWebviewOrigin,
  PlatformChannels,
} from "@spark/shared";

// The Coding Plan official-site page preload:
// - mounts window.forgeBridge in the site page's main world, exposing three capabilities:
//   1) notifyPurchaseComplete: notifies the host renderer via sendToHost after purchase completes;
//   2) getLang / onLangChange: reads the App's current locale and subscribes to runtime switches;
//   3) getReportContext: reads the purchase-source context the App injects;
//   4) openExternal: opens external links in the system default browser. <a target="_blank"> in the webview
//      is routed by setWindowOpenHandler to an internal Browser tab by default, but the site wants
//      external links like terms/management to open the system browser directly, so the site script intercepts them and forwards through this method.
// - getLang reads the main world's window.__forgeLang__ (injected by the App via executeJavaScript);
//   onLangChange listens for the forge-coding-plan-lang-change CustomEvent in the main world
//   (likewise dispatched by the App via executeJavaScript on locale changes).
//   Because the whole bridge mounts on the main world through contextBridge.executeInMainWorld,
//   sharing one window with page scripts, events get through.
// - The site page's main world gets no Node / ipcRenderer primitives; only business functions are exposed.
// Follows the contextBridge.executeInMainWorld pattern of embeddedBrowserJavaScriptDialog.ts
// (usable under sandbox=true + contextIsolation=true, with precedent).
//
// Injection timing: when Electron's webview will-attach-webview hook judges by params.src that this is the site purchase page,
// it switches webPreferences.preload to this file (see desktopWindowChrome.ts).

const PUBLIC_BRIDGE_KEY = "forgeBridge";
const NATIVE_BRIDGE_KEY = "__forgeCodingPlanWebviewNativeBridge__";
const LANG_VAR = "__forgeLang__";
const LANG_CHANGE_EVENT = "forge-coding-plan-lang-change";
const REPORT_CONTEXT_VAR = "__forgeReportContext__";

function isTrustedCodingPlanBridgeLocation(): boolean {
  try {
    const url = new URL(window.location.href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (
      !isTrustedCodingPlanWebviewOrigin(url.origin, {
        e2eStoreBridgeEnabled: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
      })
    ) {
      return false;
    }
    if (!url.pathname.includes("coding-plan")) return false;
    if (url.searchParams.get("embedded") === "app") return true;
    // The PayPal return page itself carries no embedded=app, but returnTo points back to the embedded purchase page;
    // after paying successfully, that page still needs forgeBridge.notifyPurchaseComplete to tell the App to refresh model settings.
    if (!url.pathname.endsWith("/coding-plan/payment/callback")) return false;
    const returnTo = url.searchParams.get("returnTo");
    if (!returnTo) return false;
    const target = new URL(returnTo, url.origin);
    return (
      target.origin === url.origin &&
      target.pathname.includes("coding-plan") &&
      target.searchParams.get("embedded") === "app" &&
      !target.pathname.endsWith("/coding-plan/payment/callback")
    );
  } catch {
    return false;
  }
}

interface NotifyPurchaseCompletePayload {
  provider: "zai" | "bigmodel";
}

type CodingPlanReportContext = Record<string, string>;

interface CodingPlanNativeBridge {
  notifyPurchaseComplete(payload: NotifyPurchaseCompletePayload): void;
  openExternal(url: string): void;
}

// A Coding Plan guest navigating to PayPal still reuses the same preload configuration.
// The bridge may be exposed only to the trusted official purchase page, keeping third-party authorization pages from inheriting App communication capabilities.
if (isTrustedCodingPlanBridgeLocation()) {
  contextBridge.exposeInMainWorld(NATIVE_BRIDGE_KEY, {
    notifyPurchaseComplete(payload: NotifyPurchaseCompletePayload) {
      try {
        ipcRenderer.sendToHost(CodingPlanWebviewChannels.PurchaseComplete, {
          provider: payload.provider,
          timestamp: Date.now(),
        } satisfies import("@spark/shared").CodingPlanPurchaseCompletePayload);
      } catch {
        // sendToHost throws when the host renderer has not attached yet or the webview is destroyed;
        // the official-site page itself does not depend on this call succeeding, so staying silent is enough.
      }
    },
    openExternal(url: string) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        ipcRenderer.send(PlatformChannels.OpenExternal, {
          sourceUrl: window.location.href,
          url: parsed.toString(),
        });
      } catch {
        // Ignore illegal URLs, to prevent the official-site page from sending arbitrary IPC payloads through the bridge.
      }
    },
  } satisfies CodingPlanNativeBridge);

  contextBridge.executeInMainWorld({
    func: (
      publicBridgeKey: string,
      nativeBridgeKey: string,
      langVar: string,
      langChangeEvent: string,
      reportContextVar: string,
    ) => {
      const nativeBridge = (
        window as unknown as Record<string, CodingPlanNativeBridge | undefined>
      )[nativeBridgeKey];
      if (!nativeBridge) return;
      const bridge = {
        notifyPurchaseComplete(payload: NotifyPurchaseCompletePayload) {
          if (payload?.provider !== "zai" && payload?.provider !== "bigmodel") {
            return;
          }
          nativeBridge.notifyPurchaseComplete(payload);
        },
        // Returns the App's current locale; null while the App has not injected it (the website uses it to tell whether it is in the embedded environment).
        getLang() {
          // Note: executeInMainWorld's func body does not go through TS compilation - no `as` assertions or other TS syntax.
          const value = (window as unknown as Record<string, unknown>)[langVar];
          return value === "zh-CN" || value === "en-US" ? value : null;
        },
        getReportContext() {
          const value = (window as unknown as Record<string, unknown>)[reportContextVar];
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return null;
          }
          return value as CodingPlanReportContext;
        },
        // Subscribe to App locale runtime changes, returning an unsubscribe function.
        // On App locale changes, the forge-coding-plan-lang-change event is dispatched via executeJavaScript.
        onLangChange(callback: (locale: "zh-CN" | "en-US") => void) {
          const handler = (event: Event) => {
            const detail = (event as CustomEvent<{ locale?: unknown }>).detail;
            if (detail && (detail.locale === "zh-CN" || detail.locale === "en-US")) {
              callback(detail.locale);
            }
          };
          window.addEventListener(langChangeEvent, handler);
          return () => window.removeEventListener(langChangeEvent, handler);
        },
        openExternal(url: string) {
          nativeBridge.openExternal(url);
        },
      };
      Object.defineProperty(window, publicBridgeKey, {
        value: bridge,
        writable: false,
        configurable: false,
        enumerable: false,
      });
    },
    args: [PUBLIC_BRIDGE_KEY, NATIVE_BRIDGE_KEY, LANG_VAR, LANG_CHANGE_EVENT, REPORT_CONTEXT_VAR],
  });
}
