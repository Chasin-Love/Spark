// Bundled scheduled-task templates.
// The template catalog was designed to load from a remote scenes API; Spark ships without that
// server, so the catalog would be empty. These local scenes keep the same ClientSceneConfig shape,
// letting the existing mapper and editor work unchanged, and they only fill in when the remote
// catalog is unavailable or empty. Text is English-only here: runtime code must not carry
// translated literals (locale files own translations), and the UI falls back to English.

import type { ClientSceneConfig } from "@spark/services";

interface BundledScheduledTemplate {
  id: string;
  cronExpr: string;
  titleEn: string;
  promptEn: string;
}

const BUNDLED_SCHEDULED_TEMPLATES: BundledScheduledTemplate[] = [
  {
    id: "bundled-daily-standup",
    cronExpr: "0 9 * * 1-5",
    titleEn: "Daily standup summary",
    promptEn:
      "Summarize this project's git activity since yesterday (commits, authors, files changed) as a short standup update, then list anything that looks unfinished.",
  },
  {
    id: "bundled-weekly-review",
    cronExpr: "0 18 * * 5",
    titleEn: "Weekly project review",
    promptEn:
      "Review this project's git history from the past week and write a short weekly summary: what shipped, what is still open, and one suggested focus for next week.",
  },
  {
    id: "bundled-ci-watch",
    cronExpr: "0 8 * * *",
    titleEn: "Morning CI and test check",
    promptEn:
      "Check this project's test and CI state: run the test suite if one is configured, report failures with their likely cause, and flag any dependency or lint warnings worth acting on.",
  },
];

export function buildBundledAutomationScenes(): ClientSceneConfig[] {
  return [
    {
      namespace: "bundled",
      scene: "scheduled-task",
      options: {
        cronExpr: {
          id: "cronExpr",
          type: "cron",
          contents: {},
          items: BUNDLED_SCHEDULED_TEMPLATES.map((template) => ({
            id: `${template.id}-cron`,
            type: "cron",
            // One cron per locale is rejected by the mapper, so every locale key carries the same expression.
            contents: { en: template.cronExpr, cn: template.cronExpr },
            labels: {},
          })),
        },
        prompts: {
          id: "prompts",
          type: "prompt",
          contents: {},
          items: BUNDLED_SCHEDULED_TEMPLATES.map((template) => ({
            id: template.id,
            type: "prompt",
            contents: { en: template.promptEn },
            labels: { en: template.titleEn },
            defaults: { cronExpr: [`${template.id}-cron`] },
          })),
        },
      },
    },
  ];
}
