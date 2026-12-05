# Usage stats App Usage / Coding Plan split

## Data retention

The app usage records `model_usage`, `turn_usage`, and `tool_usage` are kept permanently, no longer auto-cleaned after 30 days.
Writes, updates, startup, and queries never delete data by record age. The full overview reads all retained data; 7-day / 30-day
only limits the query range. The existing behaviors of actively deleting sessions or clearing data are unchanged. No database migration is needed; data already cleaned by old versions cannot be recovered.
For the CLI contract and acceptance, see [Usage Observability](../apps/spark-cli/docs/design/v2/usage-observability.md).

## Goal

The settings page's 使用统计 (Usage Stats) splits into two independent paths:

- App Usage: reads only local session history, showing in-product usage activity.
- Coding Plan: reads only the currently selected Coding Plan provider, showing plan quota and monitor usage.

Coding Plan does not fall back to App Usage, local sessions, an ordinary Z.AI/BigModel API Key, or an environment-variable key.

## Top layout

```text
使用统计 (Usage Stats)    [ App Usage | Coding Plan | Project A | Project B ]
App Usage:  [ all-time summary ] [ 30d / 7d ]
Coding Plan:                         [ today / 7d / 30d ]
```

- The main tab expands account-level statistics sources: `App Usage`, the personal Coding Plan, and one entry per subscribed Team Plan project.
- The Coding Plan tab no longer follows the current workspace connection mode; a current selection of API Key, Start Plan, or Team Plan does not hide the personal / team usage sources the account owns.
- App Usage's full overview is pinned above the time-range control.
- Coding Plan's time range stays `today` / `7d` / `30d`, not using App Usage's full-overview convention.

## App Usage

```text
[ 累计 Token 数 (total tokens) ] [ 峰值 Token 数 (peak tokens) ] [ 最长聊天时长 (longest chat duration) ] [ 当前连续天数 (current streak days) ] [ 最长连续天数 (longest streak days) ]

Compact Token values in the Chinese summary metrics keep one space between the number and the unit (for example `3.7 亿`), consistent with the unit spacing of the duration and day-count metrics; other Token contexts that emphasize compact display are unaffected by this rule.
  // Always reads the full data within the current usage DB retention range, unaffected by the time-range switch below.

[ Token Activity / Calendar Grid ]                  [ Daily / Weekly / Cumulative ]
  // independent range control, reads range=all, first row is Sunday, bottom row shows month labels.
  // Daily: one cell is one day. Weekly: one column is that week's total. Cumulative: one column is total through that week.

[ Time range: 7d / 30d ]

[ Daily Token Trend Chart ]

[ Model Usage Pie Chart ]
  donut chart                                model name + tokens + percent
```

- The trend chart's plot area keeps a 24px safe zone on the left and right, ensuring the first and last date ticks render fully on both desktop and mobile Web without being clipped by the SVG boundary; the time-range tabs below use the pill style, sized to align with the task tabs.
- The full-overview row sits above the time-range control and uses the `range=all` App Usage snapshot; it only shows aggregate metrics and does not change the 7d/30d chart window below.
- The full-overview row uses no outer frame, and the container uses `rounded-xl`; in the desktop horizontal layout, metrics are separated by dedicated `w-px h-7` vertical bars, not border classes.
- Token activity sits below the full overview, with its own `每日 / 每周 / 累计` (daily / weekly / cumulative) range switch; it reads `range=all` heatmap data, unaffected by the `最近 7 天 / 最近 30 天` (last 7 days / last 30 days) chart range below.
- The Token activity grid always shows the last 52 natural weeks, aligned to natural weeks with Sunday in the first row; the 52 columns split the container evenly without horizontal scrolling, with months at the bottom. `每周` (Weekly) mode fills each column bottom-up by that week's total, and `累计` (Cumulative) mode fills bottom-up by the cumulative Tokens through that week; in both modes, hovering any cell highlights the whole column and the tooltip anchors to the column container. The tooltip uses a two-line structure: the first line shows the date/week range, the second the Token count and message turns.
- `最长聊天时长` (longest chat duration) sums the `duration_ms` of completed turns within the same session and takes the maximum, avoiding mistaking a single turn's duration for a whole chat's duration.

Data source: local session repo aggregation.

## Coding Plan

```text
[ Z.AI | BigModel ]   // shown only when both Coding Plan accounts are available

[ 5 小时剩余额度 (5-hour remaining quota) ]      [ 每周剩余额度 (weekly remaining quota) ]        [ 工具调用 (tool calls) ]
  remaining percent      remaining percent     remaining percent
  remaining progress     remaining progress    remaining progress
  Reset time (only the Usage stats settings page uniformly shows month-day + time, e.g. "9月16日 23:00"; not shown when nextResetTime is missing)

The Coding Plan status card in the settings page's Model Providers also shows the same group of remaining quotas. The three progress bars must reuse the usage chart palette in order:

- 5-hour quota: `--color-usage-chart-1`
- Weekly quota: `--color-usage-chart-2`
- Tool calls (monthly): `--color-usage-chart-3`
- Spark MCP daily quota: `--color-usage-chart-5` (the chart palette's warm yellow)

The Start Plan balance card keeps the success-state green and does not follow the Coding Plan multicolor quota palette.

模型用量 (Model usage)
[ Token 消耗总量 (total Token consumption) ] [ Top Model 1 ] [ Top Model 2 ] [ Top Model 3 ... ]
[ Multi-line Model Usage Chart ]

工具用量 (Tool usage)
[ 联网搜索 MCP (web search MCP) ] [ 网页读取 MCP (web read MCP) ] [ 开源仓库 MCP (open-source repo MCP) ... ]
[ Multi-line Tool Usage Chart ]
```

Data sources:

- quota: the plan quota card. `percentage` is the used ratio returned by the server, and the frontend must invert it to show the remaining quota percentage.
- `/api/monitor/usage/model-usage`: model usage trend and summary.
- `/api/monitor/usage/tool-usage`: tool usage trend and summary.

Only the new monitor fields are used: `x_time`, `granularity`, `modelDataList`, `modelSummaryList`, `toolDataList`, `toolSummaryList`.

## Provider / Source rules

An available Coding Plan provider must satisfy:

- provider id is `zaiCodingPlan` or `bigmodelCodingPlan`.
- provider enabled。
- provider apiKey is non-empty.

- A personal Coding Plan source comes from the active entitlement, and the tab label defaults to `Coding Plan`; when multiple personal sources exist, they can be distinguished by provider name.
- A Team Plan source comes from a subscribed enterprise plan project, and the tab label uses only the organization name; when the organization name is missing, do not fall back to the project name, organization / project ID, product name, or `Team Plan`.
- Team Plan requests must carry `organizationId` / `projectId`; personal Coding Plan requests carry no team context.
