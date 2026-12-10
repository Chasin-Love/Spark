# Anthropic Authorization Header

## Background

Spark's Anthropic Messages requests default to the AI SDK's `apiKey` config sending `x-api-key`. Some Anthropic-compatible gateways also read the same credential from `Authorization`; sending only `x-api-key` makes main conversation requests, connectivity probes and Repo Wiki short requests authenticate inconsistently.

## Goal

- Plain Anthropic transport requests must carry both `x-api-key: <api-key>` and `Authorization: Bearer <api-key>`.
- A user- or runtime-configured `Authorization` still wins, avoiding overriding Start Plan, security-check Header or proxy-side auth semantics.
- The Start Plan Anthropic endpoint keeps `Authorization: Bearer <forge-jwt>` and adds `x-api-key: <forge-jwt>`, matching the plain Anthropic dual-header shape.
- `anthropic-version: 2023-06-01` and existing `anthropic-beta`/runtime header behavior is unchanged.

## Impact Surface

- Agent main model requests: the Anthropic provider registry in `@spark/adapters`.
- Settings page connectivity probe: the `packages/services` Anthropic endpoint check.
- Repo Wiki model short requests: the hand-written Anthropic Messages HTTP request.

## Non-goals

- Does not change OpenAI, OpenAI-compatible, Responses or Gemini auth headers.
- Does not turn Start Plan's Bearer semantics into a bare token.
- Adds no protocol fields; this is provider runtime header assembly behavior.
