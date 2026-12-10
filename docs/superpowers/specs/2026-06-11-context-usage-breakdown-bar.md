# Context Usage Breakdown Bar

## Background

The context usage popover currently shows only total used / size and the cache hit rate. The Agent can already tally context characters by source in the `context_usage_snapshot` debug log, but the UI chain never receives this per-source data, so users cannot see at a glance what the context mainly consists of after each turn.

## Goals

- In the context usage popover, reuse the header's context used progress bar, splitting the used portion by source.
- Proportions are computed from each source's `chars`; show only percentages, never raw character or token counts.
- Sources cover at least: Messages, System prompt, Other, Skills, Tool prompt, System tools, MCP tools; Other maps to the agent-internal `meta_user_context`, avoiding the hard-to-read "meta user" concept in the UI.
- The field must be optional. Old agents, old snapshots or requests without a breakdown keep showing only the existing totals and cache hit rate.
- Desktop `desktop-continuous` and phone `web-remote-replayable` only pass through the same usage payload, never changing snapshot, stream, queue, owner or recovery semantics.

## Data flow

1. The Agent runtime generates the context usage snapshot from the actual request options before the main model request.
2. Take `{ source, chars }` from the snapshot's `categories`, filter out invalid or zero values, and put them into the `ModelComplete` payload as `contextUsageBreakdown`.
3. The App/service compatibility layer maps `contextUsageBreakdown` onto the old task stream's `usage_update.breakdown`.
4. The UI store, runtime snapshot and replay projection keep this optional field.
5. `ChatContextUsage` computes segment widths and legend percentages with `breakdown[].chars / sum(chars)`, assigning colors in descending share order: the larger the share, the darker the color.
6. If a final or recovered snapshot carries only `used/size/cache` without a breakdown, and its `used/size` matches the current live usage, the UI must keep the live `usage_update.breakdown`, so the snapshot alignment after task_complete does not wipe out the proportion bar.

## UI rules

- The used portion of the header's used progress splits directly into source segments; no second proportion bar is drawn in the body.
- Segments use the context breakdown-specific blue scale tokens, close to the reference UI's low-saturation blue segments, never reusing the global usage chart's rainbow palette; colors are assigned by current sort order, the largest share getting the darkest.
- The legend uses a compact row layout, supporting Chinese and English and narrow mobile Web widths, never showing raw char/token counts.
- With no breakdown or zero total characters, the header progress bar falls back to a plain single-color used fill, leaving the compress button and cache hit rate unaffected.
- The cache hit rate keeps its existing display logic.

## Non-goals

- Never change the token source or computation of context window used / size.
- Never expose every tool/skill detail from the debug log to the UI.
- No new ordering semantics for the desktop busy queue or the phone replayable queue.

## Relationship to Context composition

The bar's `{source, chars}` is a coarse projection of the [Context composition](../../../apps/spark-cli/docs/design/v2/model/context-composition.md) fine categories; both come from the same decomposition.

- The wire format's 7 `source` values stay unchanged. The fine categories (reminders, page tools, deferred-loading tools, compression summaries) appear only in the Context composition query results, projected back to these 7 values per that doc's §3.1 table.
- After the omission fix, reminders (environment, mode, subagent list, etc.) count into "Other" (`meta_user_context`), and deferred-loading tools count only by name and description. Segment proportions get more accurate; legend and color rules are unchanged.
