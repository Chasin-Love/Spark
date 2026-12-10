# Todo 106: MCS and Site Capability Rule Correction

> Status: implementation, real SDK wire verification and item-by-item re-review done. 2026-09-10. For implementation/test evidence, the per-boundary re-review and the real-environment limits see [this batch's delivery review](./provider-todos-105-113-delivery-review.md).

## Principles and goals

Follow [Design V2's Match config maintenance principles](../design-v2/design.md): mainstream configs, official first, never lowering default capabilities for lagging third-party compatible implementations; site rules are maintained one rule per concrete URL.

## Confirmed changes

1. Remove the broad declaration enabling MCS for all `claude-*` on the Anthropic official site. Declare MCS per the officially supported models and API Schemas; Sonnet 5 must not be wrongly enabled, and the existing native web search must not be collaterally turned off.
2. Restore `claude-opus-4-8`'s model-level MCS default support under Anthropic Messages, covering the defined prefix/suffix forms, never requiring proxy sites to allow it separately. When a proxy does not support it, the user can turn it off in Personal; fix the current test that says "Opus 4.8 on an unknown site must be false".
3. Write one site rule for each of the following two items, with API `anthropic-messages` and any model, both declaring `supportsMidConversationSystem: true` and `supportsNativeWebSearch: true`:
   - `https://forge.z.ai/api/v1/forge-plan/anthropic`
   - `https://forge.z.ai/api/v1/off-peak/anthropic`
4. Split the merged-URL site rules involved this round per URL (including the plain Z.ai / BigModel endpoints); keep each URL's existing independent capabilities, never giving one site another site's capability by splitting rules. No unrelated rule or Runtime rework.

## Check basis and boundaries

- The current actual Built-in resolution has been rechecked: official `claude-sonnet-5`'s MCS is true; proxy Opus 4.8, Start and Off-Peak's MCS are false.
- Before the rework, `fe8a3159c7^`'s `contracts/src/model/mid-conversation-system.ts` and `contracts/src/tools/websearch.ts` both allowed by the `z.ai` domain and its subdomains; so the two endpoints above originally had MCS and native web search both declared supported. This evidence confirms the old code behavior, never posing as a passed real-gateway test.
- The [official Anthropic MCS doc](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages) states Sonnet 5 does not support MCS; at implementation time check against the officially supported models, never using a blanket Claude brand match.
- Runtime keeps consuming only the final attributes; the old URL allowlist and fast-model special-casing are not restored, and Selection, account state or the post-failure retry policy are not modified.
- An explicit Personal off keeps priority, never invalidated by a model or site default on.

## Acceptance checklist

- [x] Config parsing regression added first: officially supported / unsupported models, third-party Opus 4.8, prefix/suffix models, API type isolation.
- [x] Rechecked the four Providers of BigModel / Z.ai Start and off-peak, with final MCS and native web search both on; the plain Coding Plan does not regress.
- [x] Verified URL normalization and negative cases, never mis-matching unrelated domains / paths; a personal off can override the default.
- [x] Verified at the final request encoding: a standalone system reminder when on, the existing user reminder when off, and the native search tool encoding; not only the config booleans.
- [x] Ran the related tests as a whole batch, re-reviewed the rule hierarchy and override order, recorded the real-service verification limits, and never treated a local request capture as upstream acceptance.

## Implementation and re-review evidence

- Per the official MCS doc's current support list, declared Opus 4.8/5, Fable 5/5.1, Mythos 5/5.1 in `modelApiRules`; Sonnet 5 is not enabled. Removed the official URL's broad MCS, keeping its search declaration.
- Plain Coding Plan, Start and Off-Peak each maintain MCS/search per URL; the original three-URL media rules are also split per URL, never extending the media capability to Off-Peak.
- `mcs-capability-rules.test.ts` + Builtin integrity + rule-collections: 20 passed, covering official/proxy, prefix/suffix and dotted aliases, different APIs, exact-path negative cases, trailing slashes, Personal false and the eight Account Providers.
- `builtin-mcs-search-wire.test.ts` goes through release rules → Core reminder projection → actual SDK/Adapter → mock fetch, 7 scenarios passed; combined with the existing MCS wire/WebSearch, 14 passed. Confirmed the four Start/Off-Peak system reminders and native search tool encodings, Sonnet degrading to a user reminder, proxy Opus enabled and personally turned off.
- Item-by-item re-review: no Runtime URL/model allowlist, no new auth or retry branch, no Selection write; rule order and the Personal final override are kept. The test Keys/network are all fixtures; no real service was called.
- Official evidence: [MCS supported models](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages), rechecked 2026-09-10. Fable 5.1 templates / other capabilities continue under Todo113, with no duplicate templates added here.
