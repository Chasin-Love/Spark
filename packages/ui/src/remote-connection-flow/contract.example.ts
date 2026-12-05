import type { RemoteConnectionFlowOptions } from "@/remote-connection-flow/contract.js";
/** The project wizard takes over directory selection after the device is connected; no session is prepared before saving succeeds. */
export function projectConnectionOptions(
  ports: Pick<RemoteConnectionFlowOptions, "onConnect" | "onCancelSession" | "onSelectProject">,
  chooseAndSaveProject: (connectionId: string) => Promise<void>,
): RemoteConnectionFlowOptions {
  return { ...ports, onConnectionReady: chooseAndSaveProject };
}
