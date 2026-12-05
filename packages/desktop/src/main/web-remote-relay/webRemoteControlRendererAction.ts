import { randomUUID } from "node:crypto";
import { BrowserWindow, ipcMain } from "electron";
import {
  PlatformChannels,
  WEB_REMOTE_CONTROL_RENDERER_ACTION_TIMEOUT_MS,
  webRemoteControlRendererActionResultSchema,
  type WebRemoteControlRendererActionRequest,
  type WebRemoteControlRendererActionResult,
} from "@spark/shared";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type WebRemoteControlRendererActionInput = DistributiveOmit<
  WebRemoteControlRendererActionRequest,
  "requestId"
>;
export type WebRemoteControlRendererActionSuccess = Extract<
  WebRemoteControlRendererActionResult,
  { success: true }
>;

/**
 * Hand a phone action to the target window's Renderer for execution.
 * Pin/archive must go through the same controller route as the sidebar (including post-archive session cleanup), so Main never writes the store directly.
 */
export function runWebRemoteControlActionInRenderer(
  windowId: number,
  action: WebRemoteControlRendererActionInput,
): Promise<WebRemoteControlRendererActionSuccess> {
  const win = BrowserWindow.fromId(windowId);
  if (!win || win.isDestroyed()) {
    return Promise.reject(new Error("Desktop window is not available for Web remote control."));
  }
  const request = {
    ...action,
    requestId: `web-remote-action-${randomUUID()}`,
  } as WebRemoteControlRendererActionRequest;

  return new Promise((resolve, reject) => {
    const dispose = () => {
      clearTimeout(timeout);
      ipcMain.removeListener(PlatformChannels.WebRemoteControlRendererAction, handleResult);
    };
    const timeout = setTimeout(() => {
      dispose();
      reject(new Error("Web remote control action timed out."));
    }, WEB_REMOTE_CONTROL_RENDERER_ACTION_TIMEOUT_MS);

    const handleResult = (event: Electron.IpcMainEvent, payload: unknown) => {
      // Accept only the target window's reply for this requestId; same-name channel messages from other windows are ignored outright.
      if (event.sender.id !== win.webContents.id) return;
      const result = webRemoteControlRendererActionResultSchema.safeParse(payload);
      if (!result.success || result.data.requestId !== request.requestId) return;
      dispose();
      if (result.data.success) resolve(result.data);
      else reject(new Error(result.data.error));
    };

    ipcMain.on(PlatformChannels.WebRemoteControlRendererAction, handleResult);
    win.webContents.send(PlatformChannels.WebRemoteControlRendererAction, request);
  });
}
