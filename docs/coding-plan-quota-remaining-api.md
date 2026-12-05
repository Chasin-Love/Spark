# Coding Plan Quota Remaining API

Date: 2026-06-29

## Purpose

The usage dashboard's `Quota remaining` shows the Coding Plan's remaining quota, including the 5-hour quota, Weekly quota and MCP quota.

## API

```http
GET /api/monitor/usage/quota/limit
```

## Auth

Uses API Key auth.

```http
authorization: <API Key>
```

Notes:

- The `authorization` header passes the full API Key directly.
- No extra `Bearer` prefix is concatenated.
- The usage dashboard reads the currently selected Coding Plan provider, not a plain model provider's API Key.

## Quota Card Matching Rules

Quota cards are identified by the `type`, `unit` and `number` fields in the quota API's `limits[]`.

| Dashboard card | Match condition |
|---|---|
| 5-hour quota | `type === "TOKENS_LIMIT"` and `unit === 3` and `number === 5` |
| Weekly quota | `type === "TOKENS_LIMIT"` and `unit === 6` |
| MCP quota | `type === "TIME_LIMIT"` and `unit === 5` and `number === 1` |

## Percentage Display

The API's `percentage` is treated as "percentage used".

The frontend shows the remaining percentage using:

```ts
remainingPercentage = 100 - percentage;
```
