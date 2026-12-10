import type { LaunchMarks } from "@spark/shared";

// Launch timing (epoch ms): T0 process creation / T1 main JS / T2 whenReady. T3 is recorded in loadWindow.
// A standalone module, avoiding being dragged down by index.js's bootstrap side-effect chain (e.g. desktopHostProcess also reads these marks).
// process.getCreationTime is an API Electron extends onto process; it does not exist under node (including unit tests), so guard it.
const launchCreatedAt =
  (typeof process.getCreationTime === "function" ? process.getCreationTime() : null) ?? Date.now();
const launchMainStart = Date.now();
let launchAppReady = launchMainStart;

export function markMainLaunchAppReady(): void {
  launchAppReady = Date.now();
}

export function getMainLaunchPartialMarks(): Omit<LaunchMarks, "loadUrl"> {
  return { createdAt: launchCreatedAt, mainStart: launchMainStart, appReady: launchAppReady };
}
