import { useCallback, useEffect, useRef } from "react";
import { EMBEDDED_BROWSER_DESIGN_BRIDGE, EmbeddedBrowserWebviewChannels } from "@spark/shared";
import {
  buildDesignPageSignalsScript,
  buildDesignRuntimeCommandScript,
  buildDesignRuntimeInstallScript,
  parseDesignPageInfo,
  parseDesignPageSignals,
  parseDesignRuntimeEvents,
  parseDesignRuntimeReply,
  type DesignPageInfo,
  type DesignPageSignals,
  type DesignRuntimeCommand,
  type DesignRuntimeEvent,
} from "@spark/design-runtime";
import { logger } from "@/logger.js";

// The design tools' host <-> page communication (docs/browser-use/2026-11-03-browser-design-mode-spec.md section 2).
//
//   every dom-ready / did-stop-loading --signals script--> onSignals (decides whether the design tools appear automatically)
//   active and dom-ready / just became active --install script--> onInstalled(info) (the host re-pushes pin comments etc. to the page)
//   page postMessage --fixed guest preload--sendToHost--> ipc-message(DesignEvents) --> onEvent
//   host -> page: run(command) goes through executeJavaScript
//
// The injection generation increments on every dom-ready; late injection results from old pages are discarded.

export type DesignRuntimeWebview = Pick<
  ElectronWebviewTag,
  "executeJavaScript" | "addEventListener" | "removeEventListener" | "getURL"
>;

/**
 * Before dom-ready (or after the guest is gone), `<webview>`'s executeJavaScript throws synchronously instead of returning a rejected Promise;
 * uncaught, it would bubble into the React render tree and put the whole browser panel into an error boundary.
 */
function evaluate(webview: DesignRuntimeWebview, code: string): Promise<unknown> {
  try {
    return webview.executeJavaScript(code);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

function readUrl(webview: DesignRuntimeWebview): string | null {
  try {
    return webview.getURL();
  } catch {
    return null;
  }
}

export function useBrowserDesignRuntime({
  active,
  onEvent,
  onInstalled,
  onSignals,
  probeEnabled,
  webview,
  webviewGeneration,
}: {
  /** Whether the runtime should be installed in the page (the design tools are showing, or the current page has pin-comment numbers to draw) */
  active: boolean;
  onEvent: (event: DesignRuntimeEvent) => void;
  /** Called after every (re)injection succeeds; the host re-pushes pin comments, slider values and the scheme to the page here */
  onInstalled: (info: DesignPageInfo) => void;
  onSignals: (signals: DesignPageSignals, pageUrl: string) => void;
  /** Only a human user's browser tab reads design-draft signals */
  probeEnabled: boolean;
  webview: DesignRuntimeWebview | null;
  webviewGeneration: number;
}) {
  const webviewRef = useRef(webview);
  webviewRef.current = webview;
  const callbacks = useRef({ onEvent, onInstalled, onSignals });
  callbacks.current = { onEvent, onInstalled, onSignals };

  const run = useCallback(async (command: DesignRuntimeCommand): Promise<unknown> => {
    const target = webviewRef.current;
    if (!target) return null;
    try {
      const reply = parseDesignRuntimeReply(
        await evaluate(target, buildDesignRuntimeCommandScript(command)),
      );
      return reply.ok ? reply.result : null;
    } catch (error) {
      logger.debug("[BrowserDesign] Design runtime command failed", {
        command: command.type,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }, []);

  // Design-draft signals: no runtime installed, only reading data-forge-design / :root CSS variables / data-variant / section.slide.
  useEffect(() => {
    if (!probeEnabled || !webview) return;
    let disposed = false;
    const probe = () => {
      void evaluate(webview, buildDesignPageSignalsScript())
        .then((value) => {
          const signals = parseDesignPageSignals(value);
          const url = readUrl(webview);
          if (!disposed && signals && url !== null) callbacks.current.onSignals(signals, url);
        })
        // Before dom-ready the guest cannot run scripts yet; wait for the next event.
        .catch(() => undefined);
    };
    webview.addEventListener("dom-ready", probe);
    webview.addEventListener("did-stop-loading", probe);
    probe();
    return () => {
      disposed = true;
      webview.removeEventListener("dom-ready", probe);
      webview.removeEventListener("did-stop-loading", probe);
    };
  }, [probeEnabled, webview, webviewGeneration]);

  useEffect(() => {
    if (!active || !webview) return;
    let disposed = false;
    let generation = 0;
    const install = () => {
      generation += 1;
      const current = generation;
      void evaluate(
        webview,
        buildDesignRuntimeInstallScript(EMBEDDED_BROWSER_DESIGN_BRIDGE.messageKey),
      )
        .then((value) => {
          const reply = parseDesignRuntimeReply(value);
          const info = reply.ok ? parseDesignPageInfo(reply.result) : null;
          if (!disposed && current === generation && info) callbacks.current.onInstalled(info);
        })
        .catch((error: unknown) => {
          // The guest cannot execute scripts before dom-ready; install on the next dom-ready.
          logger.debug("[BrowserDesign] Design runtime injection failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    };
    const handleIpcMessage = (event: ElectronWebviewIpcMessageEvent) => {
      if (event.channel !== EmbeddedBrowserWebviewChannels.DesignEvents) return;
      for (const designEvent of parseDesignRuntimeEvents(event.args[0])) {
        callbacks.current.onEvent(designEvent);
      }
    };
    webview.addEventListener("dom-ready", install);
    webview.addEventListener("ipc-message", handleIpcMessage);
    install();
    return () => {
      disposed = true;
      webview.removeEventListener("dom-ready", install);
      webview.removeEventListener("ipc-message", handleIpcMessage);
      // Restore the page (overlays, preview styles, CSS variables, scheme); ignored when the webview is already destroyed.
      void evaluate(webview, buildDesignRuntimeCommandScript({ type: "dispose" })).catch(
        () => undefined,
      );
    };
  }, [active, webview, webviewGeneration]);

  return { run };
}
