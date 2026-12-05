import type { Locale } from "@spark/shared";
import enUS from "./locales/en-US.js";
import { applyProductName, resolveProductName } from "../branding/productName.js";

const PRODUCT_NAME = resolveProductName(
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}) as Record<
    string,
    string | undefined
  >,
);

/**
 * The language → translation messages map. IntlProvider and ErrorBoundary share this one copy.
 * The ja/ru/ko tables may miss keys (for example the official build's safety-check copy exists only in Chinese and English); on a miss fall back to en-US first,
 * so the UI never shows a bare key; the Chinese table is complete and needs no merging.
 */
const RAW_LOCALE_MESSAGES: Record<Locale, Record<string, string>> = {
  // Spark is English only: every locale id resolves to the English table. The other locale files
  // are no longer imported (they are kept in the repo and in backups only).
  "zh-CN": enUS,
  "en-US": enUS,
  "ja-JP": enUS,
  "ru-RU": enUS,
  "ko-KR": enUS,
};

/** The literal brand word in every table is replaced by the product name slot. */
export const LOCALE_MESSAGES: Record<Locale, Record<string, string>> = Object.fromEntries(
  Object.entries(RAW_LOCALE_MESSAGES).map(([locale, table]) => [
    locale,
    applyProductName(table, PRODUCT_NAME),
  ]),
) as Record<Locale, Record<string, string>>;
