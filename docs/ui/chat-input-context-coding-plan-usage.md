# Chat Input Context Coding Plan Usage

## Background

The chat input's context usage popover can show the current task's context usage, the Start Plan daily balance and the Coding Plan remaining quota at the same time. The sidebar footer no longer shows Usage Remaining, avoiding a duplicate entry with the Usage page and the input context.

The input popover is different: it sticks close to the current message-sending model, so the Coding Plan remaining quota it shows must follow the user's currently selected model provider, never appearing just because another Coding Plan entitlement exists on the account.

## Rules

- When the currently selected model provider is `builtin:zai-coding-plan`, the context usage popover may show the Z.ai Coding Plan remaining quota.
- When the currently selected model provider is `builtin:bigmodel-coding-plan`, the context usage popover may show the BigModel Coding Plan remaining quota.
- When the current BigModel family connection selects `team-plan:builtin:bigmodel-coding-plan:*`, the context usage popover must show that Team Plan team project's remaining quota; having no personal Coding Plan entitlement must not make the Team Plan popover entry disappear.
- When the currently selected model provider is Start Plan, a plain API Key, a custom provider or any other non-Coding-Plan provider, no paid Coding Plan remaining quota is shown.
- Start Plan keeps using its own Start Plan balance panel and does not reuse the paid Coding Plan quota display.
- The sidebar footer keeps only the upgrade/renewal entry and the plan badge next to the account; remaining quota details are viewed from the Usage page or the input context.

## Implementation constraints

- The context usage Coding Plan provider is resolved from the current model value or the custom supplier key.
- The resolution result only accepts a paid Coding Plan provider id; Start Plan is never mapped back to the same-brand paid Coding Plan.
- BigModel Team Plan is not a new provider id; it reuses the `builtin:bigmodel-coding-plan` model catalog, but expresses the concrete team project through the team source key in `modelProviderFamilySelectedKeys.bigmodel`.
- The Team Plan quota query must carry the corresponding `organizationId` / `projectId`, so the service layer copies and uses the team project API Key; the personal/default context of `builtin:bigmodel-coding-plan` alone is not enough.
- The provider and entitlement passed to the context panel must be filtered to the paid Coding Plan provider or Team Plan source matching the current model, so `resolveCodingPlanUsageRemainingState` never auto-falls back to another entitled provider.

## Quota popover layout

- The context usage popover is fixed at `w-80` (320px) and must not widen because the official Server MCP quota appears.
- 5-hour, Weekly, Tool calls and the official Server MCP share a quota grid of at most three columns: when there are fewer than three main quota cards, MCP joins the same row, using one to three columns by total card count; when there are already three main quota cards, MCP spans all three columns on the next row.
- When MCP shares a row with the main quotas, it uses the same vertical card structure: title with info icon, remaining percentage with reset date, progress bar; when spanning the whole row, it follows the compact horizontal order `Forge MCP → remaining percentage · reset date → progress bar`.
- The MCP row's percentage and progress bar keep using the "remaining" basis; the progress bar reuses the chart palette's warm yellow `--color-usage-chart-5`, with no separate MCP color variable. The date may truncate when space is short, and the progress bar keeps a readable width first.
- When there are already 3 main quota cards, the progress bar width of the MCP spanning row must equal the bar width of a single card above, consistent with the `(100% - 16px) / 3` and `gap-2` grid basis.
- The MCP spanning row uses no separate background container; a top `border-border` divider distinguishes it from the three quotas above. Same-row cards get no extra divider, keeping the same grid rhythm as adjacent quotas.
- The `Forge MCP` name matches the "5 hour / weekly" titles above, using `text-foreground-subtle` with no extra bold; no gold gradient or shimmer, with yellow kept only on the progress bar.
- An info icon follows the `Forge MCP` name; on mouse hover or keyboard focus, the unified `ControlHintTooltip` shows "Spark built-in plugin MCP daily total quota". The description copy must support Chinese-English i18n, and the icon must not squeeze the remaining amount and progress bar on the right.
- Desktop and mobile Web share the same compact layout, with no single-end-only width branch added.
