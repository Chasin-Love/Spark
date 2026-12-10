import type { Transport } from "@modelcontextprotocol/client";
import type { PluginSandboxHandle, PluginSandboxPlatformPort } from "@spark/shared/mcp-apps";
import { MCP_APPS_TEARDOWN_TIMEOUT_MS } from "@spark/shared/mcp-apps";
import type { PluginUiHostBridge } from "./pluginUiHostBridge.js";

/**
 * The wrap-up order of instance unmount: a handshaken instance first gives the page a cleanup window of `ui/resource-teardown` (a reply or timeout), then closes the bridge and port,
 * and releases the old registration by the captured sandboxId/initId, which must not affect pages created with a new credential.
 */
export function runPluginUiHostTeardown(input: {
  bridge: PluginUiHostBridge | null;
  transport: Transport | null;
  wasAttached: boolean;
  handle: PluginSandboxHandle | null;
  platform: Pick<PluginSandboxPlatformPort, "disposeSandbox">;
  setTimer: (callback: () => void, ms: number) => () => void;
  teardownTimeoutMs?: number;
}): Promise<void> {
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const release = () => {
    void input.bridge?.close().catch(() => undefined);
    void input.transport?.close().catch(() => undefined);
    if (input.handle) {
      void input.platform
        .disposeSandbox(input.handle.sandboxId, input.handle.initId)
        .catch(() => undefined)
        .finally(resolveDone);
    } else resolveDone();
  };
  if (!input.bridge || !input.wasAttached) {
    release();
    return donePromise;
  }
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    release();
  };
  const timeout = input.teardownTimeoutMs ?? MCP_APPS_TEARDOWN_TIMEOUT_MS;
  const cancelTimer = input.setTimer(finish, timeout + 100);
  input.bridge.teardownResource({}, { timeout }).then(
    () => {
      cancelTimer();
      finish();
    },
    () => {
      cancelTimer();
      finish();
    },
  );
  return donePromise;
}
