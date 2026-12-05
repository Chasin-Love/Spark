import type { UiLocale, SupportedLocale } from "@spark/contracts";
import { enUS } from "./locales/en-US.js";
import {
  DEFAULT_LOCALE,
  detectLocale,
  isSupportedLocale,
  isUiLocale,
  resolveLocale,
  SUPPORTED_LOCALES,
} from "./locale.js";
import type { SparkCopy } from "./types.js";

export {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  detectLocale,
  isSupportedLocale,
  isUiLocale,
  resolveLocale,
};
export type { LocaleDetectionInput } from "./locale.js";
export type { CliCopy, TuiCopy, UiLocale, SupportedLocale, SparkCopy } from "./types.js";

const CATALOGS: Record<SupportedLocale, SparkCopy> = {
  "en-US": enUS,
  // English-only rebrand: the zh-CN locale resolves to the English catalog.
  "zh-CN": enUS,
};

export function getSparkCopy(locale?: UiLocale | string, detected?: string | null): SparkCopy {
  return CATALOGS[resolveLocale(locale, detected)];
}
