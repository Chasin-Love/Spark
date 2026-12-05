// Windows taskbar icon for runs that are not the installed app (dev run, "electron ." from a
// source folder). There the taskbar button belongs to electron.exe and shows the Electron atom,
// even though the window itself has the Spark icon. Setting the icon and the app details
// explicitly gives the taskbar group the Spark icon. Installed builds already get it from the
// installer, so they are left alone.
export interface TaskbarIconWindow {
  setIcon(icon: string): void;
  setAppDetails?(details: {
    appId?: string;
    appIconPath?: string;
    appIconIndex?: number;
    relaunchCommand?: string;
    relaunchDisplayName?: string;
  }): void;
}

export function applyWindowsTaskbarIcon(
  win: TaskbarIconWindow,
  options: {
    platform: string;
    isPackaged: boolean;
    icoPath: string;
    appId: string;
    // Windows only uses the taskbar group icon when the relaunch command and display name are set
    // with it (Electron docs: relaunchCommand and relaunchDisplayName must be set together).
    relaunchCommand?: string;
    relaunchDisplayName?: string;
    fileExists: (path: string) => boolean;
    warn?: (message: string, error: unknown) => void;
  },
): boolean {
  if (options.platform !== "win32" || options.isPackaged) return false;
  if (!options.fileExists(options.icoPath)) {
    options.warn?.("[taskbar-icon] icon file not found: " + options.icoPath, null);
    return false;
  }
  try {
    win.setIcon(options.icoPath);
    win.setAppDetails?.({
      appId: options.appId,
      appIconPath: options.icoPath,
      appIconIndex: 0,
      ...(options.relaunchCommand && options.relaunchDisplayName
        ? { relaunchCommand: options.relaunchCommand, relaunchDisplayName: options.relaunchDisplayName }
        : {}),
    });
    return true;
  } catch (error) {
    options.warn?.("[taskbar-icon] could not set the taskbar icon", error);
    return false;
  }
}
