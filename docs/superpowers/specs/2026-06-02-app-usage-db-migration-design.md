# App usage rework: migrate the data source to the spark agent database

Date: 2026-06-02
Branch: feat/new-agent

> 2026-11-06 update: this document records the historical design at migration time. The original 30-day auto-cleanup policy has been cancelled, and the three usage tables are kept permanently;
> 7 days / 30 days are only query ranges. The current data retention and display conventions are as defined in
> [App usage spec](../../usage-stats-app-coding-plan-split.md) and
> [CLI usage contract](../../../apps/spark-cli/docs/design/v2/usage-observability.md).

## Background and goals

All data of the "App Usage" panel currently comes from **local session JSON files**
(`~/.spark/sessions/*.json`), which the host process's `usageStatsAggregator.ts` **estimates** into tokens using
"character count / 3" and aggregates into three blocks: summary, heatmap and trend, supporting
the time filters All / 7d / 30d.

The spark agent has added an observability database (migration `0010_usage_observability`), with three tables recording
**real** usage data:

- `model_usage` — real tokens (input / output / reasoning / cache read and write), provider/model,
  query_source, status, latency (duration, TTFT), retries, errors
- `turn_usage` — aggregated per user turn, with tool call count/error count, tokens, latency
- `tool_usage` — each tool call: tool name, approval status, read-only/destructive, duration, output bytes, errors
- Retention of 30 days (`USAGE_RETENTION_DAYS = 30`, deleted automatically after expiry)

**Goal**: **fully replace** the app usage panel's data source with agent database statistics, remove the character estimation pipeline,
and use the new data to add a real token breakdown, tool usage statistics and reliability metrics.

## Key decisions (confirmed with the user)

1. **Retention conflict → the UI adapts to 30 days**: the time filter changes from `全部 / 7d / 30d` (All / 7d / 30d) to `7d / 30d`
   (drop "All"); the heatmap shrinks from 52 weeks to 30 days. The database retention is not changed.
2. **Scope of new metrics**: real Token breakdown + tool usage statistics + quality/reliability metrics.
   **Not done**: breakdown by query_source (main conversation/compact/sub-agent/workflow).
3. **Heatmap form → 30-day calendar grid** (about 5 columns, GitHub style), each cell = that day's real total token count.
4. **Data fetch path → Spark Protocol**: add a protocol method, with the agent side aggregating via SQL and returning the result.

## Architecture and data flow

The host process **does not directly hold** the agent's SQLite; the agent is a separate child process, and the host can only request data through
the Spark Protocol (stdio JSON-RPC) (the existing `session/list` and `session/messages` follow this pattern).
Aggregation goes on the **agent side (SQL)**, rather than pulling raw rows back to the host to compute — it saves stdio transfer and naturally carries the 30-day window.

```
旧:  useAppUsageStats → usageStatsService.getAppUsageSnapshot()
        → readPersistedSessionFiles(~/.spark/sessions/*.json)      [删]
        → buildUsageStatsSnapshot()  字符数/3 估算                 [删]

新:  useAppUsageStats → usageStatsService.getAppUsageSnapshot()
        → sparkProtocolClient.request("usage/stats", {range,timeZone})   [新协议方法]
        → [agent 子进程] handler → SessionStore 新增 read 方法
        → SQL GROUP BY 聚合 model_usage / turn_usage / tool_usage        [真实数据]
        → 回传 AppUsageSnapshot
```

**Alternative (not adopted)**: the host process opens the same `default.db` file read-only directly. Rejected because:
it accesses the same DB concurrently with the agent, couples to the schema in two places, and violates the "new code goes through Spark Protocol" convention.

## Metric changes

### Summary

A fixed 8 cards. The mapping is as follows:

| Old card | Handling | New card | Data source |
|---|---|---|---|
| Token usage (characters/3 estimate) | Replace with real | **Real Token** (total, subtitle splits input/output/cache) | `model_usage.computed_total_tokens` etc. |
| Message count | Delete, replace | **Conversation turns** | row count of `turn_usage` |
| Session count | Keep | Session count | distinct `session_id` |
| Active days | Keep | Active days | distinct day(`started_at`) |
| Current/longest streak | Merge | **Consecutive active days** (within 30 days) | day(`started_at`) |
| Peak hours | Delete (moved to the heatmap) | **Cache hit rate** | `cache_read / (input + cache_creation + cache_read)` |
| Most used model | Keep | Most used model (by real tokens) | `model_usage` GROUP BY model |
| — | New | **Tool calls** (total + error rate) | `tool_usage` |
| — | New | **Reliability** (model error rate / average TTFT) | `model_usage.status`, `time_to_first_token_ms` |

> 8 of the 9 candidates. Default trade-off: keep "Consecutive active days" and "Reliability", because "Tool calls" is already
> fully expanded in block 4, so one of them can be omitted in the summary to stay at 8; it can be fine-tuned during implementation without affecting the architecture.

### Heatmap

- **Delete**: the 52-week calendar and the character-count-based `activityScore`.
- **Replace**: a 30-day calendar grid (about 5 columns), where each cell's color depth = that day's `computed_total_tokens`;
  the tooltip shows token / turns / tool call count.

### Trend

- **Keep** the structure (a daily bar chart stacked by model), with the data switched to real tokens (`computed_total_tokens`).
- The time filter drops "All" and becomes `7d / 30d`; bucketing is simplified (7d by day, 30d by day).

### New block 4: Tool Usage

- From `tool_usage`, a Top tools ranking: call count, error rate, average duration.
- Horizontal bars + a small table.

## Files involved

### Agent side (fetch + aggregate)

- `apps/spark-cli/packages/contracts/src/interfaces/session-store.port.ts`
  — `UsageStorePort` gains read-only aggregation methods (it currently has only write methods) and result types.
- `apps/spark-cli/packages/adapters/src/storage/session-store/repositories/usage.ts`
  — Add SQL aggregation queries (GROUP BY day / model / tool, with the 30-day + range filter).
- `apps/spark-cli/packages/adapters/src/storage/session-store/sqlite-session-store.ts`
  — Proxy the new read methods.
- `packages/shared/src/forge-protocol/index.ts`
  — New protocol method `usage/stats` + zod input/result schema, registered in `forgeProtocolMethods`.
- The agent server-side handler (same place as `session/list`) — handles `usage/stats`.

### Host service side (switch the data source)

- `packages/services/src/usage-stats/usageStatsService.ts`
  — `getAppUsageSnapshot()` switches to `forgeProtocolClient` / `forgeAgentService`.
- **Delete**: `usageStatsAggregator.ts`, `repo/sessionUsageRepo.ts`, `usageStatsSeries.ts`, and
  the character estimation constants (`ESTIMATED_TOKEN_CHAR_DIVISOR`, `estimateTokensFromCharacterCount` etc.).
- `packages/shared/src/usage-stats.ts`
  — Update types: remove the character/estimate fields, add the token breakdown / cache hit / tool / reliability fields.

### UI side

- `packages/ui/src/settings/usage-stats/AppUsagePanel.tsx`
  — The new summary card set; the range tabs drop "All" (`UsageStatsRange` becomes `"7d" | "30d"`).
- `packages/ui/src/settings/usage-stats/usageStatsUiParts.tsx`
  — The heatmap changes to 30 days; add a tool usage block component.
- `packages/ui/src/settings/usage-stats/AppUsageDailyModelBarChart.tsx`
  — Real tokens.
- i18n keys added and removed (`settings.usage.range.all` removed, etc.).

### Untouched

- The whole Coding Plan tab and the BigModel monitor API line stay as they are.

## Tests

- **Agent SQL aggregation**: feed known `model_usage` / `turn_usage` / `tool_usage` rows into an in-memory SQLite,
  and assert the aggregation results (modeled on the existing tests of `repositories/usage.ts`).
- **Protocol layer**: round-trip validation of the `usage/stats` schema input/result.
- **Host service**: mock the protocol client, and assert the `getAppUsageSnapshot` field mapping is correct.
- **UI**: snapshot rendering (summary cards / 30-day heatmap / trend / tool table).

## Risks and notes

- The 30-day retention means the panel never sees earlier data; the UI copy should state "last 30 days" explicitly.
- Real tokens are not comparable with the old character estimate, so historical numbers will show a "gap" after migration, which is expected.
- The "turn" semantics of `turn_usage` differ from the old "message count", so the copy needs corresponding adjustment.
- When the agent is not running / the DB is empty, the panel needs an empty state and an error state (reuse `UsageStatsErrorNotice`).
