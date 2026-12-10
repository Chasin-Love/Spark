import { createContext, useContext, useState, useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import type { Locale, LocalePreference } from "@spark/shared";
import {
  DEFAULT_LOCALE,
  isLocale,
  isLocalePreference,
  resolveLocaleFromLanguageTag,
} from "@spark/shared";
import type { BroadcastMessage, IBroadcastService, ISettingService } from "@spark/services";
import { readNavigatorLanguage, readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";
import { LOCALE_MESSAGES as MESSAGES } from "./localeMessages.js";

/** A simple intl helper: looks up a translation by id, with {key} placeholder replacement. */
export interface IntlInstance {
  formatMessage(descriptor: { id: string }, values?: Record<string, string | number>): string;
}

const LOCALE_PREFERENCE_KEY = "spark-locale-preference";
const STATE_LOCALE_CHANNEL = "state:locale";

interface LocaleBroadcastPayload {
  preference: LocalePreference;
  resolvedLocale: Locale;
}

function resolveLocaleBroadcastPayload(payload: unknown): LocaleBroadcastPayload | null {
  if (isLocale(payload)) {
    return {
      preference: payload,
      resolvedLocale: payload,
    };
  }

  if (!payload || typeof payload !== "object") {
    return null;
  }

  const candidate = payload as Partial<LocaleBroadcastPayload>;
  if (
    isLocalePreference(candidate.preference) &&
    isLocale(candidate.resolvedLocale)
  ) {
    return {
      preference: candidate.preference,
      resolvedLocale: candidate.resolvedLocale,
    };
  }

  return null;
}

export function resolveLocalePreferenceFromSettings({
  storedPreference,
  settingsLocale,
  settingsLocalePreference,
  preferSettingServiceLocale,
}: {
  storedPreference: LocalePreference | null;
  settingsLocale: Locale | undefined;
  settingsLocalePreference: LocalePreference | undefined;
  preferSettingServiceLocale: boolean;
}): LocalePreference | null {
  if (preferSettingServiceLocale && settingsLocale) {
    if (settingsLocalePreference === "system") {
      return settingsLocale;
    }
    return settingsLocale;
  }

  return storedPreference ?? settingsLocalePreference ?? settingsLocale ?? null;
}

export function shouldApplyLocaleBroadcastMessage(
  message: Pick<BroadcastMessage, "channel" | "payload" | "sourceWindowId">,
  options: {
    ignoredLocalPayload?: LocaleBroadcastPayload | null;
  } = {},
): message is Pick<BroadcastMessage, "channel"> & { payload: Locale | LocaleBroadcastPayload } {
  const payload = resolveLocaleBroadcastPayload(message.payload);
  if (message.channel !== STATE_LOCALE_CHANNEL || !payload) {
    return false;
  }
  if (
    message.sourceWindowId === undefined &&
    options.ignoredLocalPayload?.preference === payload.preference &&
    options.ignoredLocalPayload.resolvedLocale === payload.resolvedLocale
  ) {
    return false;
  }
  return true;
}

function createIntl(locale: Locale): IntlInstance {
  // noUncheckedIndexedAccess: use ?? to fall back to the default language's translation.
  const messages = MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE]!;
  return {
    formatMessage({ id }, values) {
      let msg = messages[id] ?? id;
      if (values) {
        for (const [key, val] of Object.entries(values)) {
          msg = msg.replaceAll(`{${key}}`, String(val));
        }
      }
      return msg;
    },
  };
}

interface IntlContextValue {
  intl: IntlInstance;
  locale: Locale;
  localePreference: LocalePreference;
  /**
   * Whether the language is settled: with a settingService it becomes true only after the persisted setting has been read (or the user/another window switches explicitly).
   * Before that, locale is only a placeholder initial value and must not be synced to Main or used as the language sent to the server.
   */
  localeResolved: boolean;
  setLocale: (locale: Locale) => void;
  setLocalePreference: (localePreference: LocalePreference) => void;
}

const IntlContext = createContext<IntlContextValue | null>(null);

/**
 * The i18n Provider: manages the current language and the intl instance.
 * If a settingService is passed in, the initial language is read from settings and persisted on switch.
 */
export function SparkIntlProvider({
  children,
  settingService,
  broadcastService,
  initialLocale,
  preferSettingServiceLocale = false,
  resolveSystemLocale: resolveHostSystemLocale,
}: {
  children: ReactNode;
  settingService?: ISettingService;
  broadcastService?: Pick<IBroadcastService, "send" | "onMessage">;
  initialLocale?: Locale;
  preferSettingServiceLocale?: boolean;
  resolveSystemLocale?: () => Locale | Promise<Locale>;
}) {
  const applyingBroadcastRef = useRef(false);
  const ignoredLocalLocaleBroadcastPayloadRef = useRef<LocaleBroadcastPayload | null>(null);
  const localePreferenceOperationSeqRef = useRef(0);
  const resolveNavigatorSystemLocale = useCallback((): Locale => {
    const language = readNavigatorLanguage();
    if (!language) {
      return DEFAULT_LOCALE;
    }

    return resolveLocaleFromLanguageTag(language);
  }, []);
  const resolveSystemLocale = useCallback(async (): Promise<Locale> => {
    const resolvedLocale = await resolveHostSystemLocale?.();
    if (isLocale(resolvedLocale)) {
      return resolvedLocale;
    }
    return resolveNavigatorSystemLocale();
  }, [resolveHostSystemLocale, resolveNavigatorSystemLocale]);

  const readStoredPreference = useCallback((): LocalePreference | null => {
    const raw = readSafeLocalStorage(LOCALE_PREFERENCE_KEY);
    if (isLocalePreference(raw)) {
      return raw;
    }
    return null;
  }, []);

  const persistLocalePreference = useCallback((preference: LocalePreference) => {
    writeSafeLocalStorage(LOCALE_PREFERENCE_KEY, preference);
  }, []);

  const [localePreference, setLocalePreferenceState] = useState<LocalePreference>(
    () => initialLocale ?? readStoredPreference() ?? "system",
  );
  const [systemLocale, setSystemLocale] = useState<Locale>(() => resolveNavigatorSystemLocale());
  // Note this must not be written as useState(() => !settingService): on desktop, a Provider without settingService renders the
  // database startup page first, and then a Provider with settingService renders at the same position; React would reuse the same instance's
  // state, the initial true would be carried over, and the language would be treated as "settled" before the settings finished loading. So it is derived from settingService.
  const [localeResolvedBySettings, setLocaleResolved] = useState(false);
  const localeResolved = !settingService || localeResolvedBySettings;
  const enqueueLocalePreferenceUpdate = useCallback(
    (operationSeq: number, resolvedLocale: Locale, preference: LocalePreference) => {
      if (localePreferenceOperationSeqRef.current !== operationSeq) {
        return;
      }

      // The Provider layer must not chain persisted RPCs into an unbounded waiting chain.
      // When one settingService.update pends forever, later language selections must still keep trying to persist;
      // the underlying settingService owns file write ordering; here only the latest-operation check and the error seam are done.
      void settingService?.update({
        locale: resolvedLocale,
        localePreference: preference,
      }).catch(() => {
        // A persistence failure does not block UI state and cross-window broadcast; the next language operation will try writing again.
      });
    },
    [settingService],
  );

  // Read the persisted locale from settingService.
  useEffect(() => {
    if (!settingService) return;
    let disposed = false;
    const initialOperationSeq = localePreferenceOperationSeqRef.current;
    const markResolved = () => {
      if (!disposed) {
        setLocaleResolved(true);
      }
    };
    void settingService.get().then(async (settings) => {
      if (disposed || localePreferenceOperationSeqRef.current !== initialOperationSeq) {
        // Meanwhile the user/another window switched the language explicitly, and that path marks it settled.
        return;
      }
      const nextPreference = resolveLocalePreferenceFromSettings({
        storedPreference: readStoredPreference(),
        settingsLocale: settings.locale,
        settingsLocalePreference: settings.localePreference,
        preferSettingServiceLocale,
      });
      if (disposed) {
        return;
      }
      if (nextPreference) {
        // The phone remote control and the desktop connect to the same settingService, but the phone's browser may locally retain an
        // en-US/system preference. The remote-control entry must defer to the desktop's setting.json, otherwise the desktop shows Chinese while the phone shows English.
        setLocalePreferenceState(nextPreference);
        // Whether the source is localStorage or setting.json, the final preference is written back to localStorage.
        // Bug cause: in the past the write-back happened only when preferSettingServiceLocale; after the main window resolved ja-JP or similar
        // from setting.json, localStorage stayed empty, and places that read only localStorage, the file manager's standalone window, the error boundary, and the
        // official build's request-safety-check screen, then fell back to the system language (a Chinese system rendered the whole window in Chinese).
        if (nextPreference !== readStoredPreference()) {
          persistLocalePreference(nextPreference);
        }
        if (nextPreference === "system") {
          const resolvedLocale = await resolveSystemLocale();
          if (
            disposed ||
            localePreferenceOperationSeqRef.current !== initialOperationSeq
          ) {
            return;
          }
          setSystemLocale(resolvedLocale);
          markResolved();
          if (settings.locale !== resolvedLocale) {
            // The locale in setting.json is the actual language for non-browser contexts such as the main-process menu and remote control.
            // system mode must use the host system language; the Electron renderer's navigator.language can differ from
            // macOS app.getLocale(), and writing it back directly would wrongly persist a Chinese system as English.
            enqueueLocalePreferenceUpdate(initialOperationSeq, resolvedLocale, "system");
          }
          return;
        }
      }
      markResolved();
    }, markResolved);
    return () => {
      disposed = true;
    };
  }, [
    persistLocalePreference,
    preferSettingServiceLocale,
    readStoredPreference,
    enqueueLocalePreferenceUpdate,
    resolveSystemLocale,
    settingService,
  ]);

  const locale = useMemo<Locale>(() => {
    return localePreference === "system" ? systemLocale : localePreference;
  }, [localePreference, systemLocale]);

  // Sync the UI language onto <html lang>: CJK glyph fallback (the :lang(ja)/:lang(ko) font stacks), screen-reader pronunciation,
  // and platform methods that can only reach the document (such as Web openCommunity) all rely on it; the "en" in index.html is only a placeholder.
  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocalePreference = useCallback(
    (newPreference: LocalePreference) => {
      const operationSeq = localePreferenceOperationSeqRef.current + 1;
      localePreferenceOperationSeqRef.current = operationSeq;
      setLocalePreferenceState(newPreference);
      persistLocalePreference(newPreference);
      void (async () => {
        const resolvedLocale =
          newPreference === "system" ? await resolveSystemLocale() : newPreference;
        if (localePreferenceOperationSeqRef.current !== operationSeq) {
          return;
        }
        if (newPreference === "system") {
          setSystemLocale(resolvedLocale);
        }
        setLocaleResolved(true);
        const broadcastPayload: LocaleBroadcastPayload = {
          preference: newPreference,
          resolvedLocale,
        };
        if (!applyingBroadcastRef.current && broadcastService) {
          // Cross-window language sync must not wait for the settingService persistence RPC.
          // Persistence may time out or be rejected, but the local UI and other windows should sync to the user's last choice first.
          ignoredLocalLocaleBroadcastPayloadRef.current = broadcastPayload;
          void broadcastService.send({
            channel: STATE_LOCALE_CHANNEL,
            payload: broadcastPayload,
          }).finally(() => {
            if (
              ignoredLocalLocaleBroadcastPayloadRef.current?.preference === broadcastPayload.preference &&
              ignoredLocalLocaleBroadcastPayloadRef.current.resolvedLocale === broadcastPayload.resolvedLocale
            ) {
              ignoredLocalLocaleBroadcastPayloadRef.current = null;
            }
          });
        }
        enqueueLocalePreferenceUpdate(operationSeq, resolvedLocale, newPreference);
      })();
    },
    [broadcastService, enqueueLocalePreferenceUpdate, persistLocalePreference, resolveSystemLocale],
  );

  useEffect(() => {
    if (!broadcastService) {
      return;
    }

    const subscription = broadcastService.onMessage((message) => {
      if (
        !shouldApplyLocaleBroadcastMessage(message, {
          ignoredLocalPayload: ignoredLocalLocaleBroadcastPayloadRef.current,
        })
      ) {
        return;
      }

      ignoredLocalLocaleBroadcastPayloadRef.current = null;
      const payload = resolveLocaleBroadcastPayload(message.payload);
      if (!payload) {
        return;
      }
      applyingBroadcastRef.current = true;
      try {
        // The language switch really happens in IntlProvider, so it cannot rely only on the locale field in the store.
        // The structured broadcast must carry both the user preference and the resolved language, so system is not degraded to a fixed language by other windows.
        localePreferenceOperationSeqRef.current += 1;
        setLocalePreferenceState(payload.preference);
        persistLocalePreference(payload.preference);
        setSystemLocale(payload.resolvedLocale);
        setLocaleResolved(true);
      } finally {
        applyingBroadcastRef.current = false;
      }
    });

    return () => subscription.dispose();
  }, [broadcastService, persistLocalePreference]);

  // A standalone window without settingService / broadcastService (the file manager) recognizes only localStorage;
  // when the main window writes a language switch into localStorage, this side follows through the storage event, with no need to reopen the window.
  useEffect(() => {
    if (settingService || broadcastService || typeof window === "undefined") {
      return;
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_PREFERENCE_KEY || !isLocalePreference(event.newValue)) {
        return;
      }
      localePreferenceOperationSeqRef.current += 1;
      setLocalePreferenceState(event.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [broadcastService, settingService]);

  const setLocale = useCallback(
    (newLocale: Locale) => {
      setLocalePreference(newLocale);
    },
    [setLocalePreference],
  );

  const intl = useMemo(() => createIntl(locale), [locale]);

  const value = useMemo<IntlContextValue>(
    () => ({ intl, locale, localePreference, localeResolved, setLocale, setLocalePreference }),
    [intl, locale, localePreference, localeResolved, setLocale, setLocalePreference],
  );

  return <IntlContext value={value}>{children}</IntlContext>;
}

/** Gets the intl context. */
export function useSparkIntl(): IntlContextValue {
  const ctx = useContext(IntlContext);
  if (!ctx) {
    throw new Error("useSparkIntl must be used inside SparkIntlProvider");
  }
  return ctx;
}
