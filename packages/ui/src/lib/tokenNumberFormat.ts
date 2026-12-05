export function formatCompactTokenNumber(
  locale: string,
  value: number,
  options: { maximumFractionDigits?: number } = {},
): string {
  if (!Number.isFinite(value)) {
    return "";
  }

  const maximumFractionDigits = options.maximumFractionDigits ?? 1;
  const absValue = Math.abs(value);

  // Token values should still use localized compact formatting; Chinese shows 万/亿 and English shows K/M/B.
  // Earlier, to fix the English long unit of Start Plan, all locales were mistakenly forced to K/M/B.
  return new Intl.NumberFormat(locale || undefined, {
    notation: absValue >= 1_000 ? "compact" : "standard",
    maximumFractionDigits,
    minimumFractionDigits: 0,
  }).format(value);
}

export function formatModelContextWindowLabel(contextWindow: number, _locale = "en-US"): string {
  // The capacity badge in the model list is a technical spec and should not turn into 万/亿 with the Chinese locale.
  return formatCompactTokenNumber("en-US", contextWindow);
}
