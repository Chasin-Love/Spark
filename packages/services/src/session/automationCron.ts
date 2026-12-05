import { Cron } from "croner";
import type { SparkAutomation, SparkAutomationScheduleRule } from "@spark/shared";
import { isValidCronExpr } from "#src/session/automationCronValidation.js";

export { isValidCronExpr } from "#src/session/automationCronValidation.js";

const ONE_SHOT_MISSED_RUN_GRACE_MS = 60 * 1_000;
// Recognition window for a one-shot fixed month/day cron whose "target just passed". The model's sense of "now" is often stale (time context stops at
// session/turn start), and when it converts a relative request into an absolute cron the target minute has often passed by minutes to tens of minutes. An expired
// target within the window is treated as the model miscalculating, not the user really wanting next year: <1min is executed immediately as catch-up, the rest are refused before writing with a hint to use
// delayMinutes. 30min covers real clock drift; only beyond the window (e.g. created after the target month) is the next-year semantics kept.
const ONE_SHOT_STALE_TARGET_WINDOW_MS = 30 * 60 * 1_000;
const FIXED_CALENDAR_CRON = /^\d+\s+\d+\s+\d+\s+\d+\s+\*$/;

/** Used to tell whether a directly submitted scheduleRule only updates display fields; anchorAt is ignored in the comparison. */
export function scheduleRuleDefinition(rule: SparkAutomationScheduleRule): string {
  return JSON.stringify([
    rule.unit,
    rule.interval,
    rule.hour,
    rule.minute,
    rule.weekdays ? [...rule.weekdays].sort((a, b) => a - b) : null,
    rule.monthDays ? [...rule.monthDays].sort((a, b) => a - b) : null,
    rule.months ? [...rule.months].sort((a, b) => a - b) : null,
    rule.monthlyMode ?? null,
  ]);
}

/** A one-shot fixed-calendar task used a target time that has just passed and can no longer be safely catch-up executed. */
export class StaleOneShotAutomationScheduleError extends Error {
  constructor(targetAt: number) {
    super(
      `The target time of the one-time scheduled task (${new Date(targetAt).toLocaleString()}) has already passed. For a relative time use delayMinutes. For an absolute time, make sure it is in the future and try again`,
    );
    this.name = "StaleOneShotAutomationScheduleError";
  }
}

/**
 * A pure one-shot task (non-recurring and at most one execution). The semantics of relative delay is one definite target moment,
 * not an interval-style repeat rule: after missing the window it must go terminal, and no new execution promise may be derived from a compatibility scheduleRule
 * (such as the minute rule delayMinutes lands as).
 */
export function isOneShotAutomation(
  automation: Pick<SparkAutomation, "recurring" | "maxRuns">,
): boolean {
  return !automation.recurring && (automation.maxRuns ?? 1) <= 1;
}

/**
 * Next-trigger-time computation of a cron expression (local timezone). Scheduled tasks only use croner for "parse + compute next time",
 * not for actual scheduling: the scheduling loop is done by the scheduler itself polling automation_runs / claimDue.
 */

/**
 * Compute the next trigger time of a cron (millisecond timestamp).
 * @param from Base time (ms); defaults to now. Returns the next trigger strictly later than from; null when there is no future trigger.
 */
export function computeNextRunAt(cronExpr: string, from?: number): number | null {
  const cron = new Cron(cronExpr);
  const next = cron.nextRun(from === undefined ? undefined : new Date(from));
  return next ? next.getTime() : null;
}

/**
 * Wrap "in a few minutes" into a one-shot rule anchored to the server's real clock. cronExpr is only for compatibility display,
 * and the actual nextRunAt is computed from a scheduleRule with a second-level anchorAt, avoiding a five-field cron firing a whole minute early or late.
 */
export function buildRelativeDelaySchedule(
  delayMinutes: number,
  from = Date.now(),
): Pick<SparkAutomation, "cronExpr" | "scheduleRule"> {
  const target = new Date(from + delayMinutes * 60 * 1_000);
  return {
    cronExpr: `${target.getMinutes()} ${target.getHours()} ${target.getDate()} ${target.getMonth() + 1} *`,
    scheduleRule: {
      unit: "minute",
      interval: delayMinutes,
      hour: target.getHours(),
      minute: target.getMinutes(),
      anchorAt: from,
    },
  };
}

/**
 * First trigger time of a newly created task. A one-shot fixed month/day cron that just missed its target minute would roll to the next year;
 * only a sub-minute tool-call cross-minute error may be catch-up executed immediately; an already stale target must be refused and recomputed.
 */
export function computeInitialAutomationNextRunAt(
  automation: Pick<SparkAutomation, "cronExpr" | "recurring" | "scheduleRule">,
  from = Date.now(),
): number | null {
  const nextRunAt = computeAutomationNextRunAt(automation, from);
  if (
    automation.recurring ||
    automation.scheduleRule ||
    !FIXED_CALENDAR_CRON.test(automation.cronExpr.trim())
  ) {
    return nextRunAt;
  }

  const cron = new Cron(automation.cronExpr);
  const previousRun = cron.previousRuns(1, new Date(from))[0]?.getTime();
  const targetAge =
    previousRun !== undefined &&
    from >= previousRun &&
    from - previousRun <= ONE_SHOT_STALE_TARGET_WINDOW_MS
      ? from - previousRun
      : undefined;
  const rolledToNextCalendarOccurrence =
    nextRunAt === null || nextRunAt - from > ONE_SHOT_STALE_TARGET_WINDOW_MS;
  if (targetAge !== undefined && rolledToNextCalendarOccurrence) {
    if (targetAge < ONE_SHOT_MISSED_RUN_GRACE_MS) return from;

    // Treating any past time as "just crossed the minute" would make model-miscalculated
    // relative times execute immediately after creation. Beyond one minute it is no longer safe to infer the user still wants catch-up; refuse before writing.
    throw new StaleOneShotAutomationScheduleError(from - targetAge);
  }
  return nextRunAt;
}

function atTime(date: Date, hour: number, minute: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0);
}

function firstWeekdayOfMonth(year: number, month: number, weekday: number): Date {
  const first = new Date(year, month, 1);
  return new Date(year, month, 1 + ((weekday - first.getDay() + 7) % 7));
}

/** Next run of a custom repeat rule; all computation uses local calendar time. */
export function computeScheduleRuleNextRunAt(
  rule: SparkAutomationScheduleRule,
  from = Date.now(),
): number | null {
  const interval = Math.max(1, Math.floor(rule.interval));
  const anchor = new Date(rule.anchorAt);

  if (rule.unit === "minute") {
    const step = interval * 60 * 1_000;
    // Minute intervals start from the creation/modification moment and cannot hit the next wall-clock tick early like a `*/N` cron.
    // Always deriving from the fixed anchor also avoids per-round drift accumulation after the scheduler dispatches late.
    const steps = Math.max(1, Math.floor((from - rule.anchorAt) / step) + 1);
    return rule.anchorAt + steps * step;
  }

  if (rule.unit === "hourly") {
    const base = new Date(anchor);
    base.setMinutes(rule.minute, 0, 0);
    const step = interval * 60 * 60 * 1_000;
    const steps = Math.max(0, Math.floor((from - base.getTime()) / step) + 1);
    return base.getTime() + steps * step;
  }

  if (rule.unit === "daily") {
    for (let index = 0; index < 36_600; index += 1) {
      const date = new Date(
        anchor.getFullYear(),
        anchor.getMonth(),
        anchor.getDate() + index * interval,
      );
      const candidate = atTime(date, rule.hour, rule.minute).getTime();
      if (candidate > from) return candidate;
    }
    return null;
  }

  if (rule.unit === "weekly") {
    const anchorWeek = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    anchorWeek.setDate(anchorWeek.getDate() - ((anchorWeek.getDay() + 6) % 7));
    const weekdays = [...(rule.weekdays?.length ? rule.weekdays : [1])].sort();
    for (let week = 0; week < 5_220; week += interval) {
      for (const weekday of weekdays) {
        const dayOffset = (weekday + 6) % 7;
        const date = new Date(
          anchorWeek.getFullYear(),
          anchorWeek.getMonth(),
          anchorWeek.getDate() + week * 7 + dayOffset,
        );
        const candidate = atTime(date, rule.hour, rule.minute).getTime();
        if (candidate > from) return candidate;
      }
    }
    return null;
  }

  if (rule.unit === "monthly") {
    // 1200 is both a legal monthly interval and the search boundary; the old strict less-than only checked offset=0,
    // and wrongly returned null after the current-month candidate had passed. Including the boundary is needed to compute the next round 100 years out.
    for (let offset = 0; offset <= 1_200; offset += interval) {
      const month = new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
      const candidates =
        rule.monthlyMode === "weekday"
          ? [firstWeekdayOfMonth(month.getFullYear(), month.getMonth(), rule.weekdays?.[0] ?? 1)]
          : [...(rule.monthDays?.length ? rule.monthDays : [1])]
              .sort((left, right) => left - right)
              .map((day) => new Date(month.getFullYear(), month.getMonth(), day))
              .filter((date) => date.getMonth() === month.getMonth());
      for (const date of candidates) {
        const candidate = atTime(date, rule.hour, rule.minute).getTime();
        if (candidate > from) return candidate;
      }
    }
    return null;
  }

  // yearly: months prefer rule.months (1-12 -> 0-indexed), falling back to the anchor month when absent (compatible with legacy records);
  // the day takes monthDays[0] or the anchor day. Overflow guard: e.g. 2/30 or 2/29 in a non-leap year would roll to the next month, so skip that year to avoid misfiring.
  const targetMonth =
    rule.months?.[0] != null ? (((rule.months[0] - 1) % 12) + 12) % 12 : anchor.getMonth();
  const targetDay = rule.monthDays?.[0] ?? anchor.getDate();
  for (let offset = 0; offset < 400; offset += interval) {
    const date = new Date(anchor.getFullYear() + offset, targetMonth, targetDay);
    if (date.getMonth() !== targetMonth) continue;
    const candidate = atTime(date, rule.hour, rule.minute).getTime();
    if (candidate > from) return candidate;
  }
  return null;
}

/** Recognize an "every N minutes" cron display expression as a product schedule rule anchored at the creation moment. */
export function inferMinuteIntervalScheduleRule(
  cronExpr: string,
  anchorAt: number,
): SparkAutomationScheduleRule | undefined {
  const match = /^\*\/([1-9]\d*)\s+\*\s+\*\s+\*\s+\*$/.exec(cronExpr.trim());
  if (!match) return undefined;
  return {
    unit: "minute",
    interval: Number(match[1]),
    hour: new Date(anchorAt).getHours(),
    minute: new Date(anchorAt).getMinutes(),
    anchorAt,
  };
}

/**
 * Parse the five cron fields. Only standard 5-field cron is supported (minute hour day-of-month month day-of-week);
 * returns the plain numeric parse of each field; range fields (dow/dom/month) are comma-split, wildcard fields return undefined.
 * Falls back to undefined on failure, and the caller decides the degradation policy.
 */
function parseCronFields(cronExpr: string): {
  minute?: number;
  hour?: number;
  monthDays?: number[];
  months?: number[];
  weekdays?: number[];
} {
  const parts = cronExpr.trim().split(/\s+/);
  // Under noUncheckedIndexedAccess, parts[i] includes undefined; destructure the first 5 fields. Only a standard 5-field cron parses;
  // with fewer fields return an empty object, and the caller falls back to the anchorAt default (avoiding treating "0 9" as a valid cron).
  const [minuteToken, hourToken, domToken, monthToken, dowToken] = parts;
  if (parts.length < 5 || minuteToken === undefined) return {};
  const parseSingle = (token: string): number | undefined => {
    if (token === "*" || token === "?") return undefined;
    const value = Number(token);
    return Number.isInteger(value) ? value : undefined;
  };
  // Range fields support comma lists (e.g. "1,3,5"); non-numeric tokens (e.g. "*/2", "1#1") are ignored,
  // since these step/ordinal expressions are beyond the carrier scenario (only over-cap steps go through a carrier), degrade to defaults directly.
  const parseList = (token: string): number[] | undefined => {
    if (token === "*" || token === "?") return undefined;
    const values = token
      .split(",")
      .map((piece) => Number(piece))
      .filter((value) => Number.isInteger(value));
    return values.length > 0 ? values : undefined;
  };
  return {
    minute: parseSingle(minuteToken),
    hour: hourToken === undefined ? undefined : parseSingle(hourToken),
    monthDays: domToken === undefined ? undefined : parseList(domToken),
    months: monthToken === undefined ? undefined : parseList(monthToken),
    weekdays: dowToken === undefined ? undefined : parseList(dowToken),
  };
}

/**
 * Normalize the session-side custom repeat carrier (intervalUnit + interval) into the authoritative scheduleRule.
 *
 * cron fields have step caps (minute 59, hour 24, day-of-month 31, month 12),
 * so "every 50 hours", "every 40 days", "every 13 months" cannot be expressed directly in five-field cron. All session-side "every N units" use the controlled carrier
 * intervalUnit+interval to carry the real interval, with cronExpr as legal compatibility display only; this function parses the compatibility cron fields
 * into the hour/minute/weekdays/monthDays/months that scheduleRule needs, while the real interval comes in via the carrier.
 * anchorAt is the real creation/modification moment passed by the caller (service), and the scheduling engine advances from it.
 *
 * When compatibility cron fields are missing (e.g. the '* * * * *' placeholder), fall back to safe defaults (weekday=[1], monthDays=[1],
 * months=anchor month), so the scheduling engine can still compute the next round instead of silently returning null.
 */
export function buildIntervalScheduleRule(
  intervalUnit: SparkAutomationScheduleRule["unit"],
  interval: number,
  cronExpr: string,
  anchorAt: number,
): SparkAutomationScheduleRule {
  const fields = parseCronFields(cronExpr);
  const anchor = new Date(anchorAt);
  const minute = fields.minute ?? anchor.getMinutes();
  const hour = fields.hour ?? anchor.getHours();
  const monthDays = fields.monthDays ?? [anchor.getDate()];
  // cron's month/dow mix 1-based and 0-based; normalize them uniformly to scheduleRule semantics (see the engine implementation).
  const months = fields.months ?? [anchor.getMonth() + 1];
  const weekdays = fields.weekdays ?? [1];

  switch (intervalUnit) {
    case "minute":
      // Minute-interval scheduling advances purely from anchorAt, and hour/minute are display-only; keep the anchor hour/minute for the card display.
      return {
        unit: "minute",
        interval,
        hour: anchor.getHours(),
        minute: anchor.getMinutes(),
        anchorAt,
      };
    case "hourly":
      // The engine's hourly branch only aligns minutes with rule.minute; hour does not participate (see computeScheduleRuleNextRunAt).
      return { unit: "hourly", interval, hour: 0, minute, anchorAt };
    case "daily":
      return { unit: "daily", interval, hour, minute, anchorAt };
    case "weekly":
      return { unit: "weekly", interval, hour, minute, weekdays, anchorAt };
    case "monthly":
      return {
        unit: "monthly",
        interval,
        hour,
        minute,
        monthDays,
        monthlyMode: "date",
        anchorAt,
      };
    case "yearly":
      return { unit: "yearly", interval, hour, minute, months, monthDays, anchorAt };
    default: {
      // An invalid unit must be refused at the normalization layer, avoiding silently generating a wrong rule and writing it to the database.
      const exhaustive: never = intervalUnit;
      throw new Error(`Unsupported intervalUnit: ${String(exhaustive)}`);
    }
  }
}

export function computeAutomationNextRunAt(
  automation: Pick<SparkAutomation, "cronExpr" | "scheduleRule">,
  from?: number,
): number | null {
  return automation.scheduleRule
    ? computeScheduleRuleNextRunAt(automation.scheduleRule, from)
    : computeNextRunAt(automation.cronExpr, from);
}
