import type { PreinstalledToolsState } from "@spark/shared/preinstalled-tools";

/** Main holds only process handles; business snapshots are queried from the child process, and the Host does not wait for its initialization. */
export interface PreinstalledToolsProcessHandle {
  getState(): Promise<PreinstalledToolsState>;
  dispose(): Promise<void>;
}
