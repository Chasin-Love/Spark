import type { SparkAutomationScheduleRule } from "@spark/shared";
import {
  describeCron,
  describeCronBuilder,
  type CronBuilderState,
  type IntlLike,
} from "@/settings/automationFormat.js";

function scheduleRuleToBuilder(rule: SparkAutomationScheduleRule): CronBuilderState {
  return {
    frequency: "custom",
    hour: rule.hour,
    minute: rule.minute,
    weekdays: rule.weekdays ?? [1],
    dayOfMonth: rule.monthDays?.[0] ?? 1,
    rawExpr: "",
    customInterval: rule.interval,
    customUnit: rule.unit,
    customWeekdays: rule.weekdays ?? [1],
    customMonthDays: rule.monthDays ?? [1],
    customMonth: rule.months?.[0] ?? new Date(rule.anchorAt).getMonth() + 1,
    customMonthlyMode: rule.monthlyMode ?? "date",
  };
}

/** The card shows the authoritative scheduleRule first; only when old data lacks a rule is the summary generated from the compatible cron. */
export function describeAutomationCardSchedule(
  automation: {
    cronExpr: string;
    scheduleRule?: SparkAutomationScheduleRule;
    recurring?: boolean;
    maxRuns?: number;
  },
  intl: IntlLike,
): string {
  // A relative-time one-off task (such as "remind in 4 minutes") is stored as a minute scheduleRule for compatible display,
  // and describeCronBuilder would misshow it as a repeating "every 4 minutes" task. A one-off task ends after running once and has no frequency,
  // so, consistent with fixed-calendar cron one-off tasks, it is uniformly shown as "Custom", and the real timing is carried by the "Next run" text.
  if (automation.recurring === false && (automation.maxRuns ?? 1) <= 1) {
    return intl.formatMessage({ id: "automations.frequency.custom" });
  }
  // The compatible cron of a long monthly interval is fixed to a monthly candidate; parsing only the cron would misshow "every 30 months" as "monthly".
  if (automation.scheduleRule) {
    return describeCronBuilder(scheduleRuleToBuilder(automation.scheduleRule), intl);
  }
  return describeCron(automation.cronExpr, intl);
}
