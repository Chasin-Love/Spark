"use strict";
// Preload for the welcome animation window. Only send/on for two fixed channels.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("sparkWelcome", {
  send: (type, payload) => ipcRenderer.send("spark-welcome-fx", { type: String(type), ...(payload || {}) }),
  on: (cb) => ipcRenderer.on("spark-welcome-fx:msg", (_event, message) => cb(message)),
});
