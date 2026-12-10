/**
 * The state of the microphone permission guidance overlay (docs/chat/composer-voice-input.md "Permission guidance overlay").
 *
 * ```text
 * closed ─show()─▶ denied ─re-authorize─┬─ granted ──────────▶ closed (toast already enabled)
 *                    ▲                  ├─ denied ───────────▶ denied
 *                    │                  ├─ restart-required ─▶ restart-required ─restart Spark─▶ app restarts
 *                    │                  └─ failed ───────────▶ denied (open system settings)
 *                    └─ window focus: ensureAccess is granted ─▶ closed (toast already enabled)
 * ```
 *
 * - The overlay opens only on macOS / Windows; Linux has no system settings page and still uses a toast.
 * - Permission is checked once when the window regains focus, event-triggered, with no polling.
 * - While re-authorization is in progress (the window loses and regains focus when the system dialog opens) the focus check is skipped,
 *   to avoid calling askForMediaAccess at the same time; the result follows the return value of the re-authorization.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DesktopCommandIds } from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type {
  MicrophonePermissionGuide,
  MicrophonePermissionGuidePhase,
} from "@/voice-input/contract.js";
import { resolveVoiceInputOs } from "@/voice-input/domain/voiceInputFailure.js";

export function useMicrophonePermissionGuide(): MicrophonePermissionGuide {
  const platform = useOptionalPlatform();
  const microphone = platform?.microphone;
  const { intl } = useSparkIntl();
  const os = resolveVoiceInputOs(typeof navigator === "undefined" ? "" : navigator.userAgent);
  const [phase, setPhase] = useState<MicrophonePermissionGuidePhase | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const close = useCallback(() => setPhase(null), []);

  const closeGranted = useCallback(() => {
    setPhase(null);
    toast(intl.formatMessage({ id: "voiceInput.permission.granted" }), {
      variant: "success",
      dedupeKey: "voice-input-permission-granted",
    });
  }, [intl]);

  const show = useCallback(() => setPhase("denied"), []);

  const openSettings = useCallback(() => {
    void microphone?.openSettings("privacy");
  }, [microphone]);

  const reauthorize = useCallback(async () => {
    if (!microphone || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const result = await microphone.resetAccess().catch(() => "failed" as const);
    busyRef.current = false;
    setBusy(false);
    logger.lifecycle.info("[voice-input] reauthorize", { result });
    switch (result) {
      case "granted":
        closeGranted();
        return;
      case "restart-required":
        setPhase((current) => (current ? "restart-required" : current));
        return;
      case "failed":
        void microphone.openSettings("privacy");
        return;
      case "denied":
        return;
    }
  }, [closeGranted, microphone]);

  const relaunch = useCallback(() => {
    if (typeof platform?.executeDesktopCommand !== "function") return;
    logger.lifecycle.info("[voice-input] relaunch for microphone permission");
    platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp).catch((error: unknown) => {
      logger.lifecycle.warn("[voice-input] relaunch failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, [platform]);

  // After the user turns the switch on in system settings and returns to Spark: check once, and close the overlay if already allowed.
  const open = phase !== null;
  useEffect(() => {
    if (!open || !microphone) return;
    const onFocus = () => {
      if (busyRef.current) return;
      void microphone
        .ensureAccess()
        .catch(() => "unsupported" as const)
        .then((access) => {
          if (access === "granted" && !busyRef.current) closeGranted();
        });
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [closeGranted, microphone, open]);

  // The reference changes with state, so VoiceInputButton (memo) does not repaint with the Composer's other renders.
  return useMemo(
    () => ({
      phase,
      os: os === "windows" ? ("windows" as const) : ("mac" as const),
      available: os !== "linux",
      busy,
      show,
      close,
      openSettings,
      reauthorize,
      relaunch,
    }),
    [busy, close, openSettings, os, phase, reauthorize, relaunch, show],
  );
}
