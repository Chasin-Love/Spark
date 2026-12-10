"use strict";
// Preload for the update animation window. Exposes only send/on for the two fixed channels.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("sparkFx", {
  send: (type, payload) => ipcRenderer.send("spark-update-fx", { type: String(type), ...(payload || {}) }),
  on: (cb) => ipcRenderer.on("spark-update-fx:msg", (_event, message) => cb(message)),
});
