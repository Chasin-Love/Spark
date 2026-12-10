/**
 * Number/time formatting for observation-type workflow tool cards (shared by GetWorkflowRun and ListWorkflowRuns).
 * Pure functions with no i18n dependency: numbers and times use the Intl default locale, and only the copy goes through the message table.
 */

export function formatWorkflowTokenCount(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Math.abs(value) < 1_000) return String(Math.round(value));
  if (Math.abs(value) < 1_000_000) {
    return `${trimTrailingZero((value / 1_000).toFixed(1))}k`;
  }
  return `${trimTrailingZero((value / 1_000_000).toFixed(1))}M`;
}

function trimTrailingZero(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value;
}

// Format by UI language; the same language reuses the formatter (it used to be fixed to the system language).
const SHORT_TIMESTAMP_OPTIONS: Intl.DateTimeFormatOptions = {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
};
const shortTimestampFormats = new Map<string, Intl.DateTimeFormat>();

export function formatWorkflowTimestamp(epochMs: number, locale?: string): string {
  const key = locale ?? "";
  let format = shortTimestampFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, SHORT_TIMESTAMP_OPTIONS);
    shortTimestampFormats.set(key, format);
  }
  if (!Number.isFinite(epochMs)) return String(epochMs);
  return format.format(new Date(epochMs));
}

const DURATION_MS = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
} as const;

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * `40s` / `5m 10s` / `2h 15m` / `3d 2h`: the notation of every duration and age in the situation cross-section.
 *
 * Deliberately word-for-word the same as the `formatWorkflowRunDuration` of the GetWorkflowRun model surface
 * (apps/spark-cli/packages/core/src/tool/handlers/workflow-run-introspection.ts):
 * for the same number of the same snapshot, what the model reads and what the card draws must not look different.
 */
export function formatWorkflowDuration(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (total < DURATION_MS.minute) return `${Math.floor(total / DURATION_MS.second)}s`;
  if (total < DURATION_MS.hour) {
    const minutes = Math.floor(total / DURATION_MS.minute);
    return `${minutes}m ${padTwo(Math.floor((total % DURATION_MS.minute) / DURATION_MS.second))}s`;
  }
  if (total < DURATION_MS.day) {
    const hours = Math.floor(total / DURATION_MS.hour);
    return `${hours}h ${padTwo(Math.floor((total % DURATION_MS.hour) / DURATION_MS.minute))}m`;
  }
  const days = Math.floor(total / DURATION_MS.day);
  return `${days}d ${Math.floor((total % DURATION_MS.day) / DURATION_MS.hour)}h`;
}

/**
 * The bare duration of "how long ago" (the "ago" in the copy is joined by the message table).
 *
 * The baseline is the snapshot moment `generatedAt`, **not** `Date.now()`: when a transcript from three days ago is reopened,
 * the age on the card should still be the age of that time, otherwise the same card drifts on every re-render. With no baseline or no such moment, return
 * `undefined`; the reading side omits the whole age accordingly, and never substitutes 0 or "unknown" for something that is not known.
 */
export function formatWorkflowAge(
  generatedAt: number | undefined,
  at: number | undefined,
): string | undefined {
  if (generatedAt === undefined || at === undefined) return undefined;
  if (!Number.isFinite(generatedAt) || !Number.isFinite(at)) return undefined;
  return formatWorkflowDuration(generatedAt - at);
}
