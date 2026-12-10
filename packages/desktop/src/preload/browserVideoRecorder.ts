import { ipcRenderer } from "electron";

const RECORDER_PORT_CHANNEL = "spark-browser-video-recorder:port";

// A MessagePort cannot be proxied through contextBridge; the dedicated preload only hands the port main sent directly to
// the same trusted recorder document, exposing no ipcRenderer or any generic Electron capability.
ipcRenderer.once(RECORDER_PORT_CHANNEL, (event) => {
  const [port] = event.ports;
  if (port) window.postMessage(RECORDER_PORT_CHANNEL, "*", [port]);
});
