# Coding Plan Usage Layout

## Background

The Coding Plan panel on the Usage settings page shows three quota cards: 5-hour, weekly and MCP quota. The card body shows the remaining quota percentage and reset time, not the total quota, so the title and card names need to clearly express "remaining" or the quota type.

The same page also shows Model Usage and Tool Usage time series. `today / 7d / 30d` only affects those two usage trends and must not visually cover `Quota Remaining`, or users may wrongly think switching the time range also filters the remaining quota.

## Spec

- In the Model Provider plan card, the small title rows of 5-hour, weekly, tool calls and Spark MCP all use `min-h-6` (minimum 24px, growing with content at large font sizes), with the text, reset entry and info icon vertically centered; desktop and mobile Web share this height.
- The Coding Plan usage panel shows the "剩余额度" main title above the quota card group, and shows the current Coding Plan provider on the same title row.
- The title copy must go through i18n, never hardcoded into components.
- `Quota Remaining` and `Usage Trends` use a stronger title level than Model Usage / Tool Usage.
- Quota card names express the remaining-quota period or quota type: 5-hour remaining, weekly remaining, tool calls.
- Quota cards keep their original data source and calculation logic unchanged, still showing the remaining percentage and reset time.
- Model Usage and Tool Usage are grouped into the same `Usage Trends` area.
- `today / 7d / 30d` and the refresh button sit on the `Usage Trends` title row, meaning they control the trend data.
- The top no longer shows a separate provider area; the provider name or multi-provider switch entry merges into the `Quota Remaining` title row.
- `Quota Remaining` prefers the entitlement quota snapshot, not depending on the `Usage Trends` range snapshot.
- When opening `Settings -> Usage -> Coding Plan`, the page must actively correct the current provider's entitlement quota; the same page's trend data keeps being requested on page mount.
- The refresh button on the `Usage Trends` title row must refresh both the trend data and the current provider's entitlement quota, so the charts below never update while `Quota Remaining` still shows an old snapshot.
- Switching `today / 7d / 30d` for the same provider keeps the previous trend snapshot, so the page content never flashes empty.
- Desktop may keep showing multiple columns; narrow screens must automatically drop to a single column, so the three cards are never crowded on mobile Web.

## Acceptance

- When any quota card can show, the remaining-quota main title and the current provider appear above the card group.
- With no quota cards, the whole quota area still does not render.
- The `Usage Trends` main title shows above Model Usage and Tool Usage.
- The `today / 7d / 30d` switch control sits on the `Usage Trends` title row, not the provider row at the top of the page.
- Switching `today / 7d / 30d` never empties or flickers the `Quota Remaining` area.
- After entering the Coding Plan Usage page, `Quota Remaining` corrects once bypassing the shared TTL; clicking the refresh button updates `Quota Remaining` together with the trend charts.
- Both English and Chinese UIs show the corresponding quota copy; the in-plan monthly MCP tool quota uniformly shows as "工具调用 / Tool calls", no longer "MCP 额度 / MCP quota"; the standalone official Server MCP daily quota keeps the brand name "Spark MCP".
- An info icon shows after the `ZCode MCP` title in both Usage stats and the Model Provider plan card; on hover or keyboard focus it reuses `ControlHintTooltip` with `sidebar.usage.plan.zcodeMcpDescription`, keeping it consistent with the quota description in the input box context.
