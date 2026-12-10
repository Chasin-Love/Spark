/**
 * desktop-microphone-access external contract: the Main process's microphone system permission and system-settings jump.
 * The Renderer calls only through the preload's two IPC channels, see docs/chat/composer-voice-input.md "microphone permission".
 */
import type { MicrophoneAccessResetResult, MicrophoneAccessResult } from "@spark/shared";

export interface DesktopMicrophoneAccessContract {
  /** Register the MicrophoneAccess / OpenMicrophoneSettings IPC handlers; called only once */
  registerDesktopMicrophoneIpcHandlers(logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  }): void;
  /** Pop the system authorization prompt when macOS has not asked yet; Linux and indeterminate cases return unsupported */
  ensureMicrophoneAccess(platform?: NodeJS.Platform): Promise<MicrophoneAccessResult>;
  /** macOS: reset this App's microphone authorization record and re-request; dev builds skip tccutil; other systems return failed */
  resetMicrophoneAccess(logger: {
    warn: (...args: unknown[]) => void;
  }): Promise<MicrophoneAccessResetResult>;
}
