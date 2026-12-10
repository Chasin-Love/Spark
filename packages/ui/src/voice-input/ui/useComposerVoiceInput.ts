/**
 * Composer voice input (docs/chat/composer-voice-input.md).
 *
 * The sole owner of state is this hook's attempt:
 *
 * ```text
 *                        result: replace the voice text
 * idle ─toggle─▶ requesting ─started─▶ recording ─toggle─▶ finishing ─completed─▶ idle (final text)
 *                    ├── Escape ─────────────┴─────────────────┴──▶ idle (delete the voice text)
 *                    └── failure / user input / send / switch session / input box unavailable ─▶ idle (keep the voice text)
 * ```
 *
 * - One attemptId per recording; Host events and async callbacks take effect only while the attemptId is still the current value.
 * - No client-side timeout is added: a server-side start / idle / finish timeout ends the session with an error.
 * - The recognition result is written directly into the editor's "voice text"; the voice text is held by the editor handle (setVoiceText / endVoiceText),
 *   and voice input stops as soon as the user modifies the input box, to avoid both sides changing the editor at the same time.
 * - Logs go through logger.lifecycle: under a production build ordinary renderer logs are no-ops, and the failure reason must be able to land on disk for troubleshooting;
 *   there are only a few per recording, and they do not grow with audio chunks.
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import { logger } from "@/logger.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { toast } from "@/components/ui/toast.js";
import type {
  ComposerVoiceInput,
  VoiceInputState,
  VoiceInputStopReason,
} from "@/voice-input/contract.js";
import { startPcmCapture, type PcmCapture } from "@/voice-input/adapters/pcmCapture.js";
import { useMicrophonePermissionGuide } from "@/voice-input/ui/useMicrophonePermissionGuide.js";
import {
  classifyCapturedAudio,
  classifyGetUserMediaError,
  resolveVoiceInputFailureNotice,
  resolveVoiceInputOs,
  type VoiceInputFailure,
} from "@/voice-input/domain/voiceInputFailure.js";

interface Attempt {
  id: string;
  capture: PcmCapture | null;
  started: boolean;
  finishing: boolean;
  /** The user has typed in the input box: no more temporary results are written, and the cursor is not moved when the final result is written */
  userTookOver: boolean;
  /** Resolves when the attempt ends (completed, failed, canceled); wait for it before sending to get the final text */
  done: Promise<void>;
  resolveDone: () => void;
}

export function useComposerVoiceInput(options: {
  inputApiRef: MutableRefObject<LexicalChatInputHandle | null>;
  /** Canceled on session switch */
  sessionId: string | null | undefined;
  enabled: boolean;
  /**
   * The input box is unavailable (the Composer is disabled or hidden by an approval/Q&A card). When true toggle does not respond,
   * a recording in progress is canceled immediately and the voice text is kept (the same as switching session).
   */
  blocked: boolean;
}): ComposerVoiceInput {
  const { inputApiRef, sessionId, blocked } = options;
  // toggle is a stable callback that reads the latest blocked through a ref, to avoid pouring it into toggle's dependencies.
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const platform = useOptionalPlatform();
  const microphone = platform?.microphone;
  const { voiceInputService } = useBaseWorkspaceServices();
  const isLoggedIn = useSparkStore((state) => state.user !== null);
  const { intl, locale } = useSparkIntl();
  const available = Boolean(options.enabled && microphone && voiceInputService && isLoggedIn);
  const permissionGuide = useMicrophonePermissionGuide();
  const showPermissionGuide = permissionGuide.show;

  const [state, setState] = useState<VoiceInputState>("idle");
  const attemptRef = useRef<Attempt | null>(null);
  // The volume is pushed only to subscribers (the volume dot matrix), and does not enter this hook's state, to avoid the Composer re-rendering every 100ms.
  const levelListenersRef = useRef(new Set<(peak: number) => void>());
  const subscribeLevel = useCallback((listener: (peak: number) => void) => {
    levelListenersRef.current.add(listener);
    return () => {
      levelListenersRef.current.delete(listener);
    };
  }, []);

  const reset = useCallback(
    (attempt: Attempt, options?: { removeVoiceText?: boolean }) => {
      if (attemptRef.current !== attempt) return;
      attemptRef.current = null;
      attempt.capture?.abort();
      inputApiRef.current?.endVoiceText({ remove: options?.removeVoiceText === true });
      setState("idle");
      attempt.resolveDone();
    },
    [inputApiRef],
  );

  const notify = useCallback(
    (failure: VoiceInputFailure) => {
      const notice = resolveVoiceInputFailureNotice(
        failure,
        resolveVoiceInputOs(typeof navigator === "undefined" ? "" : navigator.userAgent),
      );
      if (notice.permissionGuide) {
        showPermissionGuide();
        return;
      }
      if (!notice.messageId) return;
      const target = notice.settingsTarget;
      toast(intl.formatMessage({ id: notice.messageId }), {
        variant: "warning",
        durationMs: target ? 8000 : undefined,
        dedupeKey: "voice-input-failure",
        ...(target && microphone
          ? {
              actionLabel: intl.formatMessage({
                id:
                  target === "privacy"
                    ? "voiceInput.action.openPrivacySettings"
                    : "voiceInput.action.openSoundSettings",
              }),
              onAction: () => void microphone.openSettings(target),
            }
          : {}),
      });
    },
    [intl, microphone, showPermissionGuide],
  );

  const fail = useCallback(
    (attempt: Attempt, failure: VoiceInputFailure, detail?: Record<string, unknown>) => {
      if (attemptRef.current !== attempt) return;
      logger.lifecycle.warn("[voice-input] failed", { attemptId: attempt.id, failure, ...detail });
      // The Host ignores cancel for an unknown or already ended attempt, so it is sent unconditionally here.
      void voiceInputService?.cancel({ attemptId: attempt.id });
      reset(attempt);
      notify(failure);
    },
    [notify, reset, voiceInputService],
  );

  /** End voice input immediately: notify the Host to cancel, and drop results that arrive afterwards. Only Escape deletes the voice text. */
  const stopAttempt = useCallback(
    (reason: "escape" | "session-change" | "blocked") => {
      const attempt = attemptRef.current;
      if (!attempt) return;
      logger.lifecycle.info("[voice-input] stopped", { attemptId: attempt.id, reason });
      void voiceInputService?.cancel({ attemptId: attempt.id });
      reset(attempt, { removeVoiceText: reason === "escape" });
    },
    [reset, voiceInputService],
  );

  const finish = useCallback(
    async (attempt: Attempt) => {
      const capture = attempt.capture;
      if (!capture || !voiceInputService) {
        // Clicking again before the microphone is open: treated as cancel.
        void voiceInputService?.cancel({ attemptId: attempt.id });
        reset(attempt);
        return;
      }
      attempt.finishing = true;
      setState("finishing");
      const stats = await capture.stop();
      if (attemptRef.current !== attempt) return;
      const failure = classifyCapturedAudio(stats);
      logger.lifecycle.info("[voice-input] capture stopped", {
        attemptId: attempt.id,
        peak: Number(stats.peak.toFixed(5)),
        durationMs: Math.round(stats.durationMs),
        bytes: stats.bytes,
        failure,
      });
      if (failure) {
        fail(attempt, failure, { stage: "capture-stats" });
        return;
      }
      // When stop() returns, the tail chunk has already been sent by sendAudio; the same RPC channel delivers in call order, so finish is certainly after the tail chunk.
      void voiceInputService.finish({ attemptId: attempt.id });
    },
    [fail, reset, voiceInputService],
  );

  // Host events: only the current attempt is handled.
  useEffect(() => {
    if (!voiceInputService) return;
    const subscription = voiceInputService.onEvent((event) => {
      const attempt = attemptRef.current;
      if (!attempt || attempt.id !== event.attemptId) return;
      switch (event.type) {
        case "started":
          attempt.started = true;
          if (!attempt.finishing) setState("recording");
          return;
        case "result":
          // After the user takes over, no more temporary results are written, to avoid fighting the user's input for the editor; the final result is written on completed.
          if (attempt.userTookOver) return;
          // A rejected write means the user changed the voice text (a case merged into the same commit as the write, which onUserInputStart cannot recognize):
          // handle it as a user takeover, and end the recording and wait for the final result, the same as clicking stop.
          if (!inputApiRef.current?.setVoiceText(event.text)) {
            attempt.userTookOver = true;
            if (!attempt.finishing) void finish(attempt);
          }
          return;
        case "completed": {
          const text = event.text.trim();
          logger.lifecycle.info("[voice-input] completed", {
            attemptId: attempt.id,
            length: text.length,
          });
          // The final text replaces only the voice text itself: text the user appended after it is kept, and the cursor is not moved on user takeover.
          // When the final text is empty, delete the voice text; when the voice text has been changed by the user, refuse the write and keep the user's version.
          inputApiRef.current?.setVoiceText(text, { preserveSelection: attempt.userTookOver });
          reset(attempt);
          if (!text) notify("no_speech");
          return;
        }
        case "error":
          fail(attempt, event.code, { source: "host" });
          return;
      }
    });
    return () => subscription.dispose();
  }, [fail, finish, inputApiRef, notify, reset, voiceInputService]);

  const begin = useCallback(async () => {
    if (!microphone || !voiceInputService) return;
    let resolveDone = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const attempt: Attempt = {
      id: crypto.randomUUID(),
      capture: null,
      started: false,
      finishing: false,
      userTookOver: false,
      done,
      resolveDone,
    };
    attemptRef.current = attempt;
    setState("requesting");
    inputApiRef.current?.beginVoiceText();

    const access = await microphone.ensureAccess().catch(() => "unsupported" as const);
    if (attemptRef.current !== attempt) return;
    logger.lifecycle.info("[voice-input] start", { attemptId: attempt.id, access });
    if (access === "denied") {
      fail(attempt, "permission_denied", { stage: "system-permission" });
      return;
    }
    // Establish the Host session first and then start capturing: audio before started is buffered by the Host in order.
    await voiceInputService.start({
      attemptId: attempt.id,
      language: locale.startsWith("zh") ? "zh-CN" : "en-US",
    });
    try {
      const capture = await startPcmCapture({
        onChunk: (chunk, peak) => {
          // Reason for the fix: audio was once dropped after finishing, but the flush of capture.stop() sends exactly after that
          // the tail chunk shorter than 100ms, so the last syllable was cut off. finishing is used only to block repeated clicks;
          // the current attempt forwards audio until stop() returns, while a canceled or superseded attempt is still dropped immediately.
          if (attemptRef.current !== attempt) return;
          void voiceInputService.sendAudio({ attemptId: attempt.id, chunk });
          for (const listener of levelListenersRef.current) listener(peak);
        },
        onEnded: () => fail(attempt, "device_ended", { stage: "capture" }),
      });
      if (attemptRef.current !== attempt) {
        capture.abort();
        return;
      }
      attempt.capture = capture;
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "UnknownError";
      fail(attempt, classifyGetUserMediaError(name), {
        stage: "getUserMedia",
        errorName: name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }, [fail, inputApiRef, locale, microphone, voiceInputService]);

  const toggle = useCallback(() => {
    if (blockedRef.current) return;
    const attempt = attemptRef.current;
    if (!attempt) {
      void begin();
      return;
    }
    if (attempt.finishing) return;
    void finish(attempt);
  }, [begin, finish]);

  // Reason for the fix: sending or user typing used to cancel directly, keeping only the temporary result and failing to get the text the server finally optimized,
  // inconsistent with clicking stop. Now both go through finish: wait for completed, and replace the voice text with the final text.
  const settle = useCallback(
    (reason: VoiceInputStopReason): Promise<void> | undefined => {
      const attempt = attemptRef.current;
      if (!attempt) return undefined;
      if (reason === "user-input" && !attempt.userTookOver) {
        attempt.userTookOver = true;
        logger.lifecycle.info("[voice-input] user took over", { attemptId: attempt.id });
      }
      if (!attempt.finishing) {
        logger.lifecycle.info("[voice-input] settling", { attemptId: attempt.id, reason });
        void finish(attempt);
      }
      return attempt.done;
    },
    [finish],
  );

  // Session switch, logout and component unmount all stop the current recognition, and the voice text is kept with the draft.
  useEffect(() => () => stopAttempt("session-change"), [stopAttempt, sessionId, available]);

  // Reason for the fix: when an approval/Q&A card appeared the Composer was merely hidden with display:none, and recording once continued without the user seeing any hint;
  // while the input box is disabled the user cannot type, yet voice could still write into it. As soon as the input box becomes unavailable, cancel immediately, and the voice text is kept with the draft.
  useEffect(() => {
    if (blocked) stopAttempt("blocked");
  }, [blocked, stopAttempt]);

  // Pressing Escape during recording or recognition only cancels voice input, and does not trigger other Escape behaviors such as stopping generation.
  useEffect(() => {
    if (state === "idle") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      stopAttempt("escape");
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [stopAttempt, state]);

  return { available, state, toggle, settle, subscribeLevel, permissionGuide };
}
