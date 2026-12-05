/**
 * The duration notation of "Worked for 1 min 42 s" (`chat.history.workedFor`), extracted from `ConversationTurnGroup`,
 * so the "Time" cell of the workflow completion card and the collapsed label of the turn header
 * are word-for-word identical: the same span of time must be written the same way in both places.
 *
 * Rules: seconds round to nearest, at least 1 second; of day / hour / minute / second only the non-zero are written, **at most two parts** (`1h 3m`,
 * no seconds); English/Japanese/Korean units attach directly to the number, while Chinese and Russian units get a space before them.
 */
type FormatMessage = (descriptor: { id: string }) => string;

interface WorkDurationPart {
  value: number;
  /** The localized unit word (`m` / `分`). */
  unit: string;
}

const UNIT_IDS = {
  day: "chat.history.duration.day",
  hour: "chat.history.duration.hour",
  minute: "chat.history.duration.minute",
  second: "chat.history.duration.second",
} as const;

/** Split into `[{value, unit}]`, for places that lay out the number and unit separately (the big number on the completion card). */
export function workDurationParts(
  durationMs: number,
  formatMessage: FormatMessage,
): WorkDurationPart[] {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const parts: WorkDurationPart[] = [];
  if (days > 0) parts.push({ value: days, unit: formatMessage({ id: UNIT_IDS.day }) });
  if (hours > 0) parts.push({ value: hours, unit: formatMessage({ id: UNIT_IDS.hour }) });
  if (minutes > 0) parts.push({ value: minutes, unit: formatMessage({ id: UNIT_IDS.minute }) });
  if (seconds > 0 || parts.length === 0) {
    parts.push({ value: seconds, unit: formatMessage({ id: UNIT_IDS.second }) });
  }
  return parts.slice(0, 2);
}

/**
 * Chinese and Russian duration units get a space between unit and number; English abbreviated units and Japanese/Korean units attach directly to the number.
 * Russian is written "10 с" per the convention: the other durations in the language table (countdown, thinking time, etc.) are all "{seconds} с",
 * and in the past only Chinese got a space here, so Russian showed both "10с" and "9 с" on the same screen.
 */
const SPACED_DURATION_UNIT_LOCALES: ReadonlySet<string> = new Set(["zh-CN", "ru-RU"]);

export function workDurationUnitSeparator(locale: string): string {
  return SPACED_DURATION_UNIT_LOCALES.has(locale) ? " " : "";
}

export function formatWorkDuration(
  durationMs: number | undefined,
  formatMessage: FormatMessage,
  locale: string,
): string | null {
  if (durationMs === undefined) return null;
  const separator = workDurationUnitSeparator(locale);
  return workDurationParts(durationMs, formatMessage)
    .map((part) => `${part.value}${separator}${part.unit}`)
    .join(" ");
}

/** Split by fully elapsed seconds, with no decimals shown; the completion duration keeps its original format. */
export function formatRunningWorkDuration(
  durationMs: number,
  formatMessage: FormatMessage,
  locale: string,
): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const separator = workDurationUnitSeparator(locale);
  const parts: string[] = [];
  if (hours) parts.push(`${hours}${separator}${formatMessage({ id: UNIT_IDS.hour })}`);
  if (hours || minutes)
    parts.push(`${minutes}${separator}${formatMessage({ id: UNIT_IDS.minute })}`);
  parts.push(`${seconds}${separator}${formatMessage({ id: UNIT_IDS.second })}`);
  return parts.join(" ");
}
