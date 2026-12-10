# MiniMax M3.1 Flash official release and legacy model maintenance

Confirmed for implementation 2026-10-26; production and test configs went to revision 38. The goal is letting users pick the official release at already-supported entries, while distinguishing stopped-for-new-users, delisted and compatibility aliases. Only configs, tests and this directory's docs are updated, reusing the existing protocol, adding no Adapter, not auto-migrating personal model choices, and not performing an online rollout.

## Official evidence and entries

- [Model release](https://platform.minimax.cn/docs/release-notes/models): official `MiniMax-M3.1-Flash` released 2026-10-19, no longer plan-only Preview.
- [Messages API](https://platform.minimax.cn/docs/api-reference/text-chat-anthropic): supports image, video, tool calls and thinking; thinking is forced, disabled is banned, `output_config.effort` supports low/medium/high/xhigh/max, default max; max output 524288, recommended 131072. The [SDK notes](https://platform.minimax.cn/docs/api-reference/text-anthropic-api) list context 1000000.
- [M Plan](https://platform.minimax.cn/docs/m-plan/intro): the Preview is retired, but old-name requests are served by the official release. [Subscription onboarding](https://platform.minimax.cn/docs/m-plan/quickstart) confirms plan Keys and pay-as-you-go Keys are separate.
- [Vendor lifecycle](https://platform.minimax.cn/docs/faq/models): M2.5/M2.7 stopped for new users October 19, stopped existing pay-as-you-go calls November 18, plan old names forward to the official release; the same page's history table also calls them delisted, a conflict that does not justify deleting early. M2/M2.1/M2.1-highspeed are listed delisted, with no existing-user grace listed.
- [OpenRouter model catalog](https://openrouter.ai/api/v1/models) and [endpoint catalog](https://openrouter.ai/api/v1/models/minimax/minimax-m3.1-flash/endpoints): `minimax/minimax-m3.1-flash` exists; model-level context 1048576, output 524288, supporting image, video, tools and reasoning. Route capacities differ, so one route's higher output cap is not generalized to every entry.
- The [Go docs](https://opencode.ai/docs/go/) list `minimax-m3.1-flash` using Chat; the [existing Go catalog](https://opencode.ai/zen/go/v1/models) also lists that ID. The [Zen catalog](https://opencode.ai/zen/v1/models) does not list the official release, so nothing is guess-added to Zen. The docs now use inference URLs; the catalog is still readable at the old path, but that does not prove old-path inference was tested; this round changes no existing template endpoint.

## Configuration contract

| template          | added model                | protocol | context | output cap/budget  | thinking tier             |
| ----------------- | -------------------------- | -------- | ------- | ------------------ | ------------------------- |
| minimax           | MiniMax-M3.1-Flash         | Messages | 1000000 | 524288             | low/medium/high/xhigh/max |
| minimax-m-plan-cn | MiniMax-M3.1-Flash         | Messages | 1000000 | 524288             | low/medium/high/xhigh/max |
| openrouter        | minimax/minimax-m3.1-flash | Messages | 1048576 | 524288             | low/medium/high/xhigh/max |
| opencode-go-chat  | minimax-m3.1-flash         | Chat     | 1000000 | 131072 (conservative budget) | max              |

All four added members are enabled by default, placed at the start of each template's members; the other members' relative order is unchanged. Exact templateId/modelId rules override the broad M3 rule, leaving the shared family rule untouched. Messages sends `output_config.effort`; the vendor's two entries additionally send `thinking.type=adaptive`, and aggregator entries pass effort along their compatible protocols. Go's first batch exposes only max, passed as Chat's `reasoning_effort`, reusing `max_tokens`. Go's five tiers, actual capacity and old-path inference still await Key verification, so the vendor's full contract must not be treated as a Go-tested result.

The added models all support text, image, video and tool calls; audio, PDF and native search are not declared. OpenRouter declares structured output per its catalog, other entries not yet. The vendor's existing base URLs stay unchanged; the docs adopting a new domain is not sufficient evidence to replace user endpoints.

| existing identity                                          | change this round                      | reason and boundary                                          |
| ---------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| minimax / MiniMax-M2.7, MiniMax-M2.7-highspeed             | enabled true → false, member kept      | new users can no longer call; re-verify deletion after grace ends |
| minimax / MiniMax-M2, MiniMax-M2.1, MiniMax-M2.1-highspeed | template members and their exact rules deleted | vendor explicitly delisted; shared rules kept, personal manual config and other vendors unaffected |
| minimax-m-plan-cn / MiniMax-M3.1-Flash-Preview             | enabled true → false, member and original params kept | the old name still forwards, not an unusable identity; the official name is added for active selection |
| minimax / MiniMax-M2.5, MiniMax-M2.5-highspeed             | stays default-off as members           | same grace as M2.7, not deleted early                        |
| vendor M3, OpenRouter/Go/Zen legacy MiniMax members        | unchanged                              | the vendor lifecycle cannot be inferred across entries, and aggregator catalogs still carry legacy models |

Personal explicit overrides of enabled, capacity and the like still win. Default-off never switches the user to the new model; a kept alias also does not mean it stays the default recommendation. The add/disable/delete list is reviewed together with the config summary. Both environments derive from the same production source, and template brand order keeps following the [排序规则](./configuration.md#供应商展示顺序).

## Verification and delivery

The two environments' new-catalog, per-tier request, lifecycle, personal override and non-target config protection tests are written before configs change. The full summary uses revision 37 as baseline, exempting only the four additions, three deletions and three enabled changes in the table; the old phased full summary is continued by this latest boundary, and existing model behavior tests are kept. Updating an entire new-file summary must not mask unrelated changes.

This round adds no UI interaction and no desktop E2E. Config checks cannot prove real account permissions, streaming, tool history or media availability; later, per the [验证规范 (validation spec)](./validation.md), each product's credentials do streaming and two-round tool callbacks, verifying all thinking tiers, capacities, old endpoints and the Preview alias. A missing Key does not block evidence-backed additions from landing.

Git revision 38 does not equal online adoption; dynamic delivery uses its own new URL and hash, never overwriting 36/37, and test and production control planes are verified separately. Rollback restores the old config with a higher revision and regenerates the test files, never lowering the revision; restoring a delisted member does not mean upstream is usable again.

2026-10-26 verification results:

- The added tests failed 14 items on the old config and passed 14 after the change; 9 files around config, the thinking Map, templates and historical behavior passed 225 items total.
- `pnpm test:unit:affected --base a803b46643b4789bac2ad6b0129915e07d0dad0a`: the officially selected 6 files, 145 items passed.
- `pnpm typecheck`, `pnpm lint` (191 pre-existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations), `pnpm provider:config:check-test` passed; format, doc links, inventory stats, two-environment hashes and the open-source feature-word checks passed.
- Both environments have 34 templates, 313 members, 126 default-enabled; only the four additions, three deletions and three enable/disable changes above happened; endpoints, brand order, account config and shared rules are unchanged.
- No real-Key inference, UI E2E or online rollout was done; the public Models catalog and offline parameter mapping do not equal tested inference.
