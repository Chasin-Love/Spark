// The App's single extension process (docs/plugins/extension-host.md): launched by Main's supervisor
// (main/extensionHostSupervisor.ts) via utilityProcess.fork.
// Responsibilities: activate extensions per the declarations given by the Window Host, hold the contribution table (run state and dynamic values), and push it to the Window Host.
// Static declarations (plugin.json) are read and validated by the Window Host; this process does not read the manifest (section 16.1).
// This process exchanges lifecycle messages with Main only over parentPort; business data only crosses the L1 port wired by Main.
import type { MessagePortMain } from "electron";
import { mainToExtensionHostMessageSchema } from "@spark/shared/extension-host";
import { CapabilityClient } from "#src/extension-host/capabilityClient.js";
import { ExtensionRegistry } from "#src/extension-host/registry.js";
import { ViewHost } from "#src/extension-host/viewHost.js";
import {
  enableEnvironmentProxy,
  exitHost,
  hostLog,
  installRuntimeGuards,
  postToMain,
} from "#src/extension-host/runtime.js";
import { connectWindowHost, type WindowConnection } from "#src/extension-host/windowConnection.js";

/** The time budget shared by all deactivates on exit and planned restart; Main force-kills after 1.5 seconds. */
const DEACTIVATE_BUDGET_MS = 1_000;

installRuntimeGuards();
// Open the environment proxy before loading any extension (section 18.1 H3): global fetch follows the settings page proxy and No Proxy.
enableEnvironmentProxy();

const capabilities = new CapabilityClient();
const views = new ViewHost();
let registry: ExtensionRegistry | null = null;
let connection: WindowConnection | null = null;
let disposing = false;

async function dispose(): Promise<void> {
  if (disposing) return;
  disposing = true;
  hostLog("info", "dispose requested; deactivating extensions");
  connection?.dispose();
  connection = null;
  await registry?.deactivateAll(DEACTIVATE_BUDGET_MS);
  hostLog("info", "extension host exiting");
  exitHost(0);
}

process.parentPort.on("message", (event: Electron.MessageEvent) => {
  const parsed = mainToExtensionHostMessageSchema.safeParse(event.data);
  if (!parsed.success) {
    hostLog("warn", "ignored an invalid control message from main");
    return;
  }
  const message = parsed.data;
  if (message.type === "extension-host/probe") {
    // Liveness probes are answered by this process's event loop: if an extension writes an infinite loop, this does not run.
    postToMain({ type: "extension-host/probe-ack", seq: message.seq });
    return;
  }
  if (message.type === "extension-host/init") {
    if (registry) return;
    registry = new ExtensionRegistry(message.gen, capabilities, views, (reason) =>
      postToMain({ type: "extension-host/request-restart", reason }),
    );
    hostLog("info", `extension host started gen=${message.gen} pid=${process.pid}`);
    postToMain({ type: "extension-host/ready", gen: message.gen });
    return;
  }
  if (message.type === "extension-host/attach-window") {
    const port = event.ports[0] as MessagePortMain | undefined;
    if (!registry || !port || disposing) return;
    // Main wires only one Window Host at a time; a new port replaces the old connection on arrival.
    connection?.dispose();
    connection = connectWindowHost({
      port,
      gen: message.gen,
      registry,
      views,
      capabilities,
      onClosed: (closed) => {
        if (connection === closed) connection = null;
      },
    });
    return;
  }
  if (message.type === "extension-host/dispose") {
    void dispose();
  }
});
