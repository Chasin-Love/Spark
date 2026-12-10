import type { Locale, PostUpdateReleaseNotesPayload } from "@spark/shared";

export type LocalizedUpdateReleaseNotes = {
  title: string;
  markdown: string;
};

export function getLocalizedUpdateReleaseNotes(
  payload: PostUpdateReleaseNotesPayload | undefined,
  locale: Locale,
): LocalizedUpdateReleaseNotes | null {
  if (!payload) {
    return null;
  }

  const defaultReleaseNotes = {
    title: payload.title,
    markdown: payload.markdown,
  };

  return (
    payload.releaseNotesByLocale?.[locale] ??
    // Release notes exist only in Chinese and English; ja-JP/ru-RU/ko-KR use English for now, and must not fall back directly to Chinese.
    (locale !== "zh-CN" ? payload.releaseNotesByLocale?.["en-US"] : undefined) ??
    (locale === "zh-CN"
      ? defaultReleaseNotes
      : (payload.releaseNotesByLocale?.["zh-CN"] ?? defaultReleaseNotes))
  );
}

export function formatUpdateReleaseDate(
  releaseDate: string | undefined,
  locale: Locale,
): string | null {
  if (!releaseDate) {
    return null;
  }

  const date = new Date(releaseDate);
  if (Number.isNaN(date.getTime())) {
    return releaseDate;
  }

  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    // The releaseDate of the update feed is usually UTC midnight. Formatting by the user's local time zone would make
    // the Americas and other time zones show the previous day, while the hover should keep the feed date stable when it shows only the release date.
    timeZone: "UTC",
  }).format(date);
}
