/**
 * desktop-microphone-access standard usage example: Main registers the IPC handlers once at startup.
 */
import type { DesktopMicrophoneAccessContract } from "./contract.js";

export function exampleDesktopMicrophoneAccess(contract: DesktopMicrophoneAccessContract): void {
  contract.registerDesktopMicrophoneIpcHandlers({ info: () => {}, warn: () => {} });
}
