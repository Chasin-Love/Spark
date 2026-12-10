# Todo 43: Models API evidence boundary and MiniMax M3 correction

> Status: done

## 1. New finding

A Provider Endpoint may offer a protocol-level Models API. It queries what the current `Endpoint + API Schema + access material` can see,
not a Base URL detached from the account:

```text
Endpoint + API Schema + Access
               |
               v
       Models API live response
               |
               +--> Model ID membership evidence
               `--> capability metadata the interface explicitly provides
               |
               v
       publisher diff reports and manual review
               |
               v
          Built-in Release
```

It does not directly override the runtime Config and does not form a fourth Overlay layer. Documentation examples only prove the interface shape and cannot replace a live
response carrying the current access material; capabilities the vendor does not return are still proven by official docs and real content-consumption tests.

## 2. MiniMax conflict correction

The old research wrongly relied on an outdated interface overview and Models API examples, treating `MiniMax-M3` as a candidate not proven by an official direct Endpoint.
The current China-region official "model invocation" docs explicitly state:

- M3 is the latest M-series model;
- 1,000,000 context, supporting Text/Image/Video;
- the China-region Anthropic Endpoint is `https://api.minimaxi.com/anthropic`;
- the China-region OpenAI Endpoint is `https://api.minimaxi.com/v1`;
- both compatibility call examples use `MiniMax-M3` directly.

So revision 4 must put M3 first in MiniMax `builtinModelIds` and enable it by default. M2.7 and highspeed stay enabled by default
as available tiers with different speed/cost; the old M2.x stay off.

## 3. Tests first and acceptance

First modify the real Built-in integrity test so revision 3 fails:

- release revision is 4;
- the first three MiniMax members are pinned to M3, M2.7, M2.7-highspeed;
- all three Exact Rules are `enabled=true`;
- M3 resolves to 1M, Text/Image/Video at the current Anthropic Endpoint.

Then minimally modify the Built-in Config and the current research report. Verify with the Provider/Provider Node targeted tests and typecheck, root
`pnpm typecheck`, `pnpm lint`, format check and `git diff --check`.

## 4. Implementation record

- Built-in Config upgraded to revision 4, with the first MiniMax member section changed to M3, M2.7, M2.7-highspeed, all three enabled by default;
- M3's existing 1M and Text/Image/Video Model Rule are unchanged, and a new real Config test pins its Effective Model Config at the China-region Anthropic
  Endpoint;
- Design now states the Models API serves only as release verification, a diff report or user-initiated import evidence, and does not form a Runtime fourth Overlay layer;
- the old research's conclusion "M3 not proven by a compatible Endpoint" was marked and corrected, and Todo 41 keeps the historical trace but is no longer a current basis;
- Provider Node 47 and Provider 151 tests pass, both packages' typecheck and the root typecheck pass; root lint passes and keeps
  33 pre-existing warnings unrelated to this round.
