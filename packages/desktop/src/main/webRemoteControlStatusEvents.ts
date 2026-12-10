import { PlatformChannels, type WebRemoteControlStatus } from "@spark/shared";

interface WebRemoteControlStatusEventTarget {
  isDestroyed(): boolean;
  webContents: {
    isDestroyed(): boolean;
    send(channel: string, status: WebRemoteControlStatus): void;
  };
}

export function sendWebRemoteControlStatusChangedToWindow(
  targetWindow: WebRemoteControlStatusEventTarget | null | undefined,
  status: WebRemoteControlStatus,
): void {
  if (
    !targetWindow ||
    targetWindow.isDestroyed() ||
    targetWindow.webContents.isDestroyed()
  ) {
    return;
  }

  // Bugfix: Web remote-control state changes are async pushes, and during window close the BrowserWindow may still exist
  // while its webContents is destroyed. Validate both object layers before sending, avoiding IPC send throws on exit/refresh.
  targetWindow.webContents.send(PlatformChannels.WebRemoteControlStatusChanged, status);
}
