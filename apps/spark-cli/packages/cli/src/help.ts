import { getSparkCopy, type SupportedLocale, type UiLocale } from "@spark/i18n";

export function formatCliHelp(
  version: string,
  locale?: UiLocale,
  detectedLocale?: SupportedLocale,
): string {
  return getSparkCopy(locale, detectedLocale).cli.help(version);
}
