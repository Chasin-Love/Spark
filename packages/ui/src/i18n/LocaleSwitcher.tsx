import { useCallback } from "react";
import { SELECTABLE_LOCALES, type Locale } from "@spark/shared";
import { TID_LOCALE_TOGGLE } from "@spark/shared/test-ids";
import { useSparkIntl } from "./IntlProvider.js";

/** The short labels on the button use each language's own native abbreviation and are not translated with the UI language. */
const LOCALE_LABELS: Record<Locale, string> = {
  "zh-CN": "En",
  "en-US": "En",
  "ja-JP": "En",
  "ru-RU": "En",
  "ko-KR": "En",
};
const FALLBACK_LOCALE: Locale = "en-US";

/**
 * The language switch button: clicking cycles through the languages in SELECTABLE_LOCALES order.
 */
export function LocaleSwitcher() {
  const { intl, locale, setLocale } = useSparkIntl();

  const cycleLocale = useCallback(() => {
    const idx = SELECTABLE_LOCALES.indexOf(locale);
    const next: Locale = SELECTABLE_LOCALES[(idx + 1) % SELECTABLE_LOCALES.length] ?? SELECTABLE_LOCALES[0] ?? FALLBACK_LOCALE;
    setLocale(next);
  }, [locale, setLocale]);

  return (
    <button
      onClick={cycleLocale}
      data-testid={TID_LOCALE_TOGGLE}
      lang={locale}
      className="cursor-pointer rounded-lg bg-btn-alt-bg px-3 py-1 text-ui-base text-btn-alt-text transition hover:bg-surface-raised"
      title={intl.formatMessage({ id: "locale.switchLanguage" })}
    >
      {LOCALE_LABELS[locale]}
    </button>
  );
}
