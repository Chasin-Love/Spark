/**
 * The preload of the CUA permission drag overlay.
 *
 * Exposes only the three things this overlay truly needs, not the main window's huge preload - the overlay is a focusless window
 * floating above system settings, and the smaller the attack surface the better.
 *
 * `startDrag` must be send, not invoke: Electron requires the native drag to start synchronously in the dragstart event chain,
 * and invoke's Promise round trip would miss the OS drag-gesture window, showing up as "holding and dragging with nothing dragged out".
 */
import { contextBridge, ipcRenderer } from "electron";
import { PlatformChannels, type CuaPermissionKind, type Locale } from "@spark/shared";

const CUA_PERMISSION_PANEL_STATE_CHANNEL = "spark:cua-permission-panel-state";

interface CuaPermissionPanelState {
  permission: CuaPermissionKind;
  /** Spark's current UI language maintained by the main process; the overlay must not separately read the system language or localStorage. */
  locale: Locale;
  /** The real Spark icon (data URL); null when unreadable, and the page keeps its placeholder graphic. */
  iconDataUrl: string | null;
}

contextBridge.exposeInMainWorld("cuaPermissionPanel", {
  /** Warm up the verified Helper path + fingerprint at mount, so a later dragstart can startDrag synchronously. */
  prepareDrag: () => ipcRenderer.invoke(PlatformChannels.PrepareCuaHelperPermissionDrag),
  /** Start the native file drag synchronously. Must be called directly inside the dragstart handler. */
  startDrag: () => ipcRenderer.send(PlatformChannels.StartCuaHelperPermissionDrag),
  /** The drag gesture has ended; the overlay can be put away. */
  notifyDragEnded: () => ipcRenderer.send(PlatformChannels.NotifyCuaHelperPermissionDragEnded),
  /** Receive the current permission stage and app icon pushed by main, for switching copy and the tile icon. */
  onState: (callback: (state: CuaPermissionPanelState) => void) => {
    const listener = (_event: unknown, payload: CuaPermissionPanelState) => callback(payload);
    ipcRenderer.on(CUA_PERMISSION_PANEL_STATE_CHANNEL, listener);
    return () => ipcRenderer.removeListener(CUA_PERMISSION_PANEL_STATE_CHANNEL, listener);
  },
});
