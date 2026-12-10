import { SUPPORTED_LOCALES, type Locale, type LocalePreference } from "./protocol.js";

/** The native name of each language, used for the language selection UI; not in the i18n copy table, and shown in the native name under any UI language. */
export const LOCALE_NATIVE_NAMES: Record<Locale, string> = {
  "zh-CN": "English",
  "en-US": "English",
  "ja-JP": "English",
  "ru-RU": "English",
  "ko-KR": "English",
};

/** Spark is English only. The other locale ids stay in the type so old saved settings still load, but they are never offered or applied. */
export const SELECTABLE_LOCALES: readonly Locale[] = ["en-US"];

export function isLocale(value: unknown): value is Locale {
  // English only: a saved zh-CN, ja-JP, ko-KR or ru-RU value is not accepted and falls back to English.
  return value === "en-US";
}

export function isLocalePreference(value: unknown): value is LocalePreference {
  return value === "system" || isLocale(value);
}

/**
 * Map a system/browser language tag (such as navigator.language, app.getLocale(), an Intl locale) to a supported UI language.
 * 'Follow system' always goes through here: zh*->zh-CN, ja*->ja-JP, ru*->ru-RU, ko*->ko-KR, and others and empty values->en-US.
 * Previously each place wrote its own `startsWith("zh") ? "zh-CN" : "en-US"`, and a change was easy to miss when adding a language.
 */
export function resolveLocaleFromLanguageTag(_tag: string | null | undefined): Locale {
  // English only.
  return "en-US";
}

/**
 * Used for scenarios with only Chinese and English content (official site/doc links, contracts where the server returns only Chinese and English content, bot messages, etc.):
 * Chinese goes to Chinese, and all other languages go to English. Note that X-Client-Language does not use this, and the header must be the real UI language.
 */
export function toZhOrEnLocale(_locale: Locale | null | undefined): "zh-CN" | "en-US" {
  // English only: Chinese content is never selected.
  return "en-US";
}

/*
 * ---- The setting.json UI language storage format (downgrade compatibility) ----
 *
 * Reason: the settings schema of v3.17.x and earlier is `locale: z.enum(["zh-CN","en-US"])`,
 * `localePreference: z.enum(["system","zh-CN","en-US"])` with no catch; when a new value such as ja-JP is read,
 * safeParse fails, settingService returns **the whole settings** as defaults, and the next arbitrary write would write the defaults back to disk.
 * On a downgrade, or when the test build/release build share setting.json, all settings would be lost.
 *
 * So when persisting:
 * - the old fields `locale` / `localePreference` are written only with values the old version recognizes (Chinese/English or system);
 * - the new fields `uiLocale` / `uiLocalePreference` store the real choice (the old version's z.object strips by default and will ignore them).
 * When reading, the new fields take priority, and the old fields are fallen back to only when missing or inconsistent with the old fields. In memory, AppSettings.locale /
 * localePreference are always the real language, so consumers such as X-Client-Language need not be aware of this conversion.
 * See docs/i18n/ui-locales.md 'setting.json storage format and downgrade compatibility' for details.
 */

/** The locale values the settings schema of old versions (v3.17.x and earlier) can recognize. */
export type LegacyPersistedLocale = "zh-CN" | "en-US";
/** The localePreference values the old-version settings schema can recognize. */
export type LegacyPersistedLocalePreference = "system" | LegacyPersistedLocale;

/** The persisted fields in setting.json related to the UI language. */
export interface PersistedSettingsLocaleFields {
  /** Old field: stores only Chinese/English, ensuring old versions can parse it. */
  locale: LegacyPersistedLocale;
  /** Old field: stores only system/Chinese/English. */
  localePreference: LegacyPersistedLocalePreference;
  /** New field: the real UI language. */
  uiLocale: Locale;
  /** New field: the real UI language preference. */
  uiLocalePreference: LocalePreference;
}

/**
 * The downgrade value when localePreference is written to the old field: system/Chinese/English are written as is, and other languages write en-US.
 * Not downgraded to system: when an old version follows the system, it writes the resolved Chinese/English back to locale, and on a Chinese system it would become Chinese,
 * further from the user's intent of 'chose a non-Chinese language'; en-US is consistent with the downgrade value of locale, and is also the copy fallback language of new languages.
 */
export function toLegacyPersistedLocalePreference(
  preference: LocalePreference,
): LegacyPersistedLocalePreference {
  return preference === "system" ? "system" : toZhOrEnLocale(preference);
}

/**
 * In-memory settings -> setting.json persisted fields. The only entry for settingService to write to disk.
 * When localePreference is missing (optional on the AppSettings type), the preference field is not written, keeping the original 'missing means system' semantics.
 */
export function toPersistedSettingsLocaleFields(settings: {
  locale: Locale;
  localePreference?: LocalePreference;
}): Pick<PersistedSettingsLocaleFields, "locale" | "uiLocale"> &
  Partial<Pick<PersistedSettingsLocaleFields, "localePreference" | "uiLocalePreference">> {
  return {
    locale: toZhOrEnLocale(settings.locale),
    uiLocale: settings.locale,
    ...(settings.localePreference === undefined
      ? {}
      : {
          localePreference: toLegacyPersistedLocalePreference(settings.localePreference),
          uiLocalePreference: settings.localePreference,
        }),
  };
}

/**
 * setting.json raw fields -> the real UI language (new fields take priority).
 *
 * A new field is trusted only when it 'equals the old field after downgrade': old versions strip the new fields, so an inconsistency normally does not occur;
 * if the user hand-edited the old field (or some future writer that recognizes only the old field changed it), the old field prevails, to avoid the new field overwriting it back.
 * When the old field is missing, use the new field directly. When the old field itself is a new value such as ja-JP (written by internal tests during this feature's development), it is recognized as usual,
 * and the next write to disk migrates it to the new format through toPersistedSettingsLocaleFields.
 */
export function resolvePersistedUiLocale(raw: Record<string, unknown>): unknown {
  const { uiLocale, locale } = raw;
  if (isLocale(uiLocale) && (locale === undefined || toZhOrEnLocale(uiLocale) === locale)) {
    return uiLocale;
  }
  return coerceKnownLocaleToEnglish(locale);
}

function coerceKnownLocaleToEnglish(value: unknown): unknown {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value)
    ? "en-US"
    : value;
}

/** Same as resolvePersistedUiLocale, acting on localePreference / uiLocalePreference. */
export function resolvePersistedUiLocalePreference(raw: Record<string, unknown>): unknown {
  const { uiLocalePreference, localePreference } = raw;
  if (
    isLocalePreference(uiLocalePreference) &&
    (localePreference === undefined ||
      toLegacyPersistedLocalePreference(uiLocalePreference) === localePreference)
  ) {
    return uiLocalePreference;
  }
  return coerceKnownLocaleToEnglish(localePreference);
}

/** Whether the old field stores a value the old version does not recognize (it needs migrating to disk soon, otherwise a downgrade would reset all settings). */
export function hasLegacyIncompatiblePersistedLocale(raw: Record<string, unknown>): boolean {
  const { locale, localePreference } = raw;
  return (
    (locale !== undefined && locale !== "zh-CN" && locale !== "en-US") ||
    (localePreference !== undefined &&
      localePreference !== "system" &&
      localePreference !== "zh-CN" &&
      localePreference !== "en-US")
  );
}
