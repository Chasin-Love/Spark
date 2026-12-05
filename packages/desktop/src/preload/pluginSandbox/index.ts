import { ipcRenderer } from "electron";
import { PluginSandboxChannels } from "@spark/shared";

/**
 * The preload of the plugin UI sandbox guest. It does one thing only: hand the MessagePort main sent over to the trusted relay shell
 * as-is via window.postMessage (contextBridge would wrap the MessagePort in a Proxy, losing native methods - the same reason as preload/index.ts).
 * No contextBridge API is exposed; the plugin iframe sits in a child frame inside the shell, and nodeIntegrationInSubFrames=false,
 * so this code runs only in the shell's top frame.
 */
const PLUGIN_SANDBOX_SCHEME = "zcode-sandbox:";

if (window.location.protocol === PLUGIN_SANDBOX_SCHEME && window.top === window) {
  ipcRenderer.on(
    PluginSandboxChannels.Init,
    (event, payload: { sandboxId?: unknown; initId?: unknown; allow?: unknown }) => {
      if (
        typeof payload?.sandboxId !== "string" ||
        typeof payload?.initId !== "number" ||
        event.ports.length !== 1
      ) {
        return;
      }
      window.postMessage(
        {
          type: "init",
          sandboxId: payload.sandboxId,
          initId: payload.initId,
          ...(typeof payload.allow === "string" ? { allow: payload.allow } : {}),
        },
        window.location.origin,
        event.ports,
      );
    },
  );
}
