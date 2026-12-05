import type { IBroadcastService } from "#src/broadcast/broadcast.js";
import type { IWindowProjectChangesService } from "#src/window-project-directory/contract.js";

export {
  createWebRemoteProjectTreeActivityBridge,
  type WebRemoteProjectTask,
} from "#src/window-project-directory/webRemoteProjectTreeActivity.js";

export function createWindowProjectChangesService(
  broadcast: Pick<IBroadcastService, "onMessage">,
): IWindowProjectChangesService {
  return {
    getCapabilities: async () => ({ version: 1 }),
    // The remote scope used to consume the Source's project broadcast. Here only window directory changes are forwarded, without widening broadcast read/write permission.
    onDidChange: (listener) =>
      broadcast.onMessage((event) => {
        if (event.channel === "state:projects") listener();
      }),
  };
}
