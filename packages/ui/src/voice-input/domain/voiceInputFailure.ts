import type { VoiceInputErrorCode } from "@spark/services";

/**
 * Voice input failure classification and prompts (docs/chat/composer-voice-input.md "Failure"). A pure function, no IO.
 */
export type VoiceInputOs = "mac" | "windows" | "linux";

export type VoiceInputFailure =
  | "permission_denied"
  | "no_device"
  | "device_busy"
  | "device_ended"
  | "silent"
  | "too_quiet"
  | "no_speech"
  | VoiceInputErrorCode;

export interface VoiceInputFailureNotice {
  /** i18n id; undefined means no prompt (a 401 is handled by the global login-expired dialog) */
  messageId?: string;
  /** The page opened by the button carrying "Open system settings" */
  settingsTarget?: "privacy" | "sound";
  /** macOS / Windows permission denied: no toast, show the permission guidance overlay */
  permissionGuide?: true;
}

export function resolveVoiceInputOs(userAgent: string): VoiceInputOs {
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/.test(userAgent)) return "mac";
  return "linux";
}

/** The DOMException.name of getUserMedia -> failure classification */
export function classifyGetUserMediaError(name: string): VoiceInputFailure {
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "permission_denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "no_device";
    default:
      // NotReadableError / AbortError / others: the device exists but cannot be opened
      return "device_busy";
  }
}

// -50 dBFS ~= 0.00316 (full scale 1.0)
const TOO_QUIET_PEAK = 10 ** (-50 / 20);
const MIN_SPEECH_MS = 300;

/** When recording ends, judge from the capture statistics whether no sound was recorded; returns null when the sound is normal */
export function classifyCapturedAudio(stats: {
  peak: number;
  durationMs: number;
}): VoiceInputFailure | null {
  if (stats.peak === 0) return "silent";
  if (stats.peak < TOO_QUIET_PEAK) return "too_quiet";
  if (stats.durationMs < MIN_SPEECH_MS) return "audio_too_short";
  return null;
}

export function resolveVoiceInputFailureNotice(
  failure: VoiceInputFailure,
  os: VoiceInputOs,
): VoiceInputFailureNotice {
  // Linux desktop environments have no unified settings page address, so only text is prompted.
  const withSettings = (
    messageId: string,
    settingsTarget: "privacy" | "sound",
  ): VoiceInputFailureNotice =>
    os === "linux" ? { messageId: `${messageId}.linux` } : { messageId, settingsTarget };
  switch (failure) {
    case "permission_denied":
      // mac / Windows use the guidance overlay (docs/chat/composer-voice-input.md "Permission guidance overlay"); Linux has no settings page, so only text is prompted.
      return os === "linux"
        ? { messageId: "voiceInput.error.permissionDenied.linux" }
        : { permissionGuide: true };
    case "silent":
      return withSettings("voiceInput.error.silent", "privacy");
    case "no_device":
      return withSettings("voiceInput.error.noDevice", "sound");
    case "device_busy":
      return withSettings("voiceInput.error.deviceBusy", "sound");
    case "unauthorized":
      return {};
    default:
      return { messageId: `voiceInput.error.${failure}` };
  }
}
