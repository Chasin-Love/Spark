# Settings Usage Stats

The settings page gains a `Usage` section showing rough usage statistics aggregated from local session snapshots.

## Data Source

- The host side gains a `usage-stats` RPC service that uniformly scans task snapshots under `~/.spark/v2/sessions/**`
- The UI does not read disk directly, only calling the service through `useUsageStats()`
- When historical data lacks usage fields, the read side falls back to the character count of `message.content + thought`, plus `task.meta.model`

## Estimation Convention

- Estimated tokens are uniformly `character count / 3`, with the divisor in `ESTIMATED_TOKEN_CHAR_DIVISOR`
- Newly written messages additionally persist:
  - `message.model`
  - `message.characterCount`
- The raw character count is saved instead of tokens directly, so historical data can be recomputed when the divisor is later adjusted

## Current Display

- Section corner radius: the overview metric cards, daily Token trend, model usage distribution, Coding Plan quota card and shared empty state all use `rounded-xl`, keeping the visual hierarchy of the main stats modules consistent
- Token activity: three independent ranges - daily, weekly, cumulative; daily shows by day, weekly shows weekly totals, cumulative shows cumulative Tokens up to the current week. Range switching uses the same pill tabs as the Hooks range switch, sized and fonted like task tabs (outer `h-7`, trigger `h-6`, `text-ui-sm`); the grid always shows the most recent 52 calendar weeks, the first row fixed to Sunday, 52 columns using `minmax(0, 1fr)` to equally split the container without horizontal scrolling, and cell gaps use `gap-0.5`；底部月份文案锚定在每月 1 日所在的周列，最多只显示最后 12 个有效月份文案，多出的起始月份段保留网格占位但文字留空，因此当前年度周期显示为去年 9 月到今年 8 月，后续按年份自然递进；每周和累计 hover 任意格时高亮整列，tooltip 锚定整列；tooltip 使用两行结构，第一行展示日期/周范围，第二行展示 Token 数和消息轮数，容器使用 `rounded-xl`
- Daily Token trend chart: shows the last 7 days by default, switchable to the last 30; blank dates are filled continuously before drawing the estimated token line; X-axis date ticks on all platforms and widths are skipped by recharts per actual plot width when they would overlap, always keeping the first and last dates, with no fixed day step and no platform/breakpoint rule switching; the Y-axis cap is computed from the single-point peak of the actually shown model lines, not the same-day total across all models and not counting unshown models, so non-stacked lines are not compressed by the total range; the Tooltip top total and each Model's value use the地化紧凑 Token 单位（中文万/亿、英文 K/M/B，并带 `tokens`），避免模型明细显示无量纲的长裸数字；Tooltip 数字使用等宽字体保证对齐，`tokens` / `tokens/s` 单位使用 UI Sans 和弱化文字色，不能继承 `font-mono`；下方时间范围 tabs 使用 pill 样式，尺寸对齐 task tabs（外层 `h-7`，trigger `h-6`、`text-ui-sm`）
- Coding Plan system health: always shows the last 7 days' Max&Pro / Lite peak-hour average Decode speed, with no time-range filter and no request or delivery of 30-day health data; a read-only label at the title's right says "last 7 days".
- Coding Plan usage trend: last 7 days / last 30 days and the model / tool dimensions all use side-by-side bar charts; old and new data both show a concrete Model / Tool checkbox list, at most 3 selected at once with at least 1 kept. Models' Token usage must carry the `tokens` unit in the top Total, Model checkbox items, Tooltip Total and Tooltip details; credit mode carries the localized "credits" unit in those four places; numbers stay fixed-width字体，单位使用 UI Sans。Tools 调用次数不添加 Token 或积分单位。旧版仅包含 Token / 调用次数的数据同样使用柱状图，不再回退折线图；积分 / 用量指标切换仅在存在积分数据时展示。折线图仅用于下方固定近 7 日的系统健康度。
- Model usage chart: estimated tokens aggregated by model, shown as a pie chart of shares; more than 6 slices merge into "other models", reusing the trend chart's `--color-usage-chart-*` color tokens; mobile keeps a 224px chart height in vertical layout, desktop splits chart and details half-half, chart height raised to 256px with max width 288px, vertically centered as a whole against the right-side details, so the donut uses available space better without growing unbounded on wide screens
- Summary metrics: estimated tokens, session count, active days, most-used model, longest session, consecutive active days
