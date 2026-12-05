import { app } from "electron";
import { getAppConfigDir } from "@spark/services/node";

export type ElectronAppPathName = "appData" | "userData";

export function isElectronAppPackaged(): boolean {
  return (
    (app as unknown as { isPackaged?: boolean } | undefined)?.isPackaged === true
  );
}

export function getElectronAppPath(name: ElectronAppPathName): string {
  const electronApp = app as unknown as
    | { getPath?: (pathName: ElectronAppPathName) => string }
    | undefined;
  if (electronApp?.getPath) {
    return electronApp.getPath(name);
  }

  // Some main-process unit tests mock only the Electron APIs the module under test needs directly;
  // importing desktopRuntimeEnv indirectly may not get app. Real desktop runs still use app.getPath;
  // Node-only tests fall back to the config directory, avoiding an import-time constant breaking unrelated tests.
  return getAppConfigDir();
}
