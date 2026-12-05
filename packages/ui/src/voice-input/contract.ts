/**
 * The external contract of voice-input (UI): the Composer depends only on the types here and the hooks / components exported by index.ts.
 */
export type VoiceInputState = "idle" | "requesting" | "recording" | "finishing";

/** The reasons the Composer triggers an end: sending a message, or the user editing the input box. Both are the same as clicking stop, and wait for the final result. */
export type VoiceInputStopReason = "submit" | "user-input";

/** The phase of the permission guidance overlay: denied offers re-authorize / open settings; restart-required prompts to restart Spark */
export type MicrophonePermissionGuidePhase = "denied" | "restart-required";

/** The microphone permission guidance overlay (docs/chat/composer-voice-input.md "Permission guidance overlay") */
export interface MicrophonePermissionGuide {
  /** null means the overlay is closed */
  phase: MicrophonePermissionGuidePhase | null;
  /** Decides the copy and whether "Re-authorize" is offered (mac only) */
  os: "mac" | "windows";
  /** Linux does not use the overlay */
  available: boolean;
  /** Re-authorization in progress */
  busy: boolean;
  show: () => void;
  close: () => void;
  openSettings: () => void;
  reauthorize: () => void;
  relaunch: () => void;
}

export interface ComposerVoiceInput {
  /** Available in the current environment (desktop, logged in, the Host provides the service) */
  available: boolean;
  state: VoiceInputState;
  toggle: () => void;
  /**
   * End the current recognition the same as clicking stop: send the tail chunk and finish, and wait for the final result to replace the voice text.
   * The returned Promise resolves when this recognition ends (completed, failed or canceled); when idle it returns undefined, and the caller need not wait.
   * The wait may span a session switch: after resuming, the caller must verify itself whether the target is still valid.
   */
  settle: (reason: VoiceInputStopReason) => Promise<void> | undefined;
  /** The guidance overlay when system permission is denied, rendered by VoiceInputButton */
  permissionGuide: MicrophonePermissionGuide;
  /** Subscribe to the peak level of each 100ms audio chunk during recording (full scale 1); returns an unsubscribe function. The reference is stable */
  subscribeLevel: (listener: (peak: number) => void) => () => void;
}
