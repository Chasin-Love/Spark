# Coding Plan Plan Card Renew Time

## Background

The purchased-state Coding Plan plan card in Model Settings shows three remaining-quota cards (5h, 1w, MCP) but does not show each quota bucket's renew/reset time. The Sidebar's remaining-quota panel already shows the same kind of time via `UsageQuotaLimit.nextResetTime`, leaving the same quota info inconsistent between the two entries.

## Goals

- The Coding Plan plan card's 5h, 1w and MCP remaining-quota cards need to show the renew time.
- The renew time shows to the right of the remaining percentage, on the same line as the percentage, avoiding an extra info line under the progress bar.
- The time source is the corresponding `UsageQuotaLimit.nextResetTime`, not derived from the subscription renewal or expiry time.
- The format reuses the sidebar remaining-quota format:
  - 5h uses dateTime: only the time within today, otherwise month-day and time.
  - 1w uses date.
  - MCP uses date.
- When `nextResetTime` is not returned or is invalid, no renew-time placeholder is shown.

## Non-goals

- Does not change the field structure of the navigation-side status card.
- Does not change the Start Plan model balance card.
- Adds no server-side or protocol fields.

## Acceptance

- On the purchased Coding Plan detail page, the 5h, 1w and MCP usage cards show the corresponding renew time when `nextResetTime` exists.
- The renew time sits to the right of the percentage; on small screens or long languages it may truncate within the same flex row without stretching the card.
- The display format matches the sidebar remaining quota.
- `pnpm typecheck` and `pnpm lint` pass.
