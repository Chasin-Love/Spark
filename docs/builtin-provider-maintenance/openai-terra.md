# OpenAI GPT-6.1 Terra config maintenance

## Scope and basis (2026-11-04)

Production and test configs move to revision 44. Only adds `gpt-6.1-terra` to the `openai` template, enabled by default, placed between `gpt-6.1-sol` and `gpt-6-luna`. Existing member order, default enable/disable and personal overrides stay as-is; `gpt-5.6-terra` is not replaced. OpenRouter, OpenCode and other entries each need their own listing and protocol basis; not expanded this time.

The [Terra official model page](https://developers.openai.com/api/docs/models/gpt-6.1-terra) declares a 1,050,000 context, 128,000 max output, text and image input, structured output; tool calling requires the Responses API. Thinking levels are `none / low / medium / high / xhigh / max`. PDF uses the existing Responses file input chain, per the [official file input docs](https://developers.openai.com/api/docs/guides/file-inputs); audio and video are not declared. The above is the official capability basis, not this project's real call results.

The template keeps `https://api.openai.com/v1` and `openai-responses`; no new protocol, SDK or auth adaptation is needed. Capabilities are declared through exact `templateId/modelId` rules, thinking levels map to `reasoning.effort`, and the output budget maps to `max_output_tokens`. Keeps the product behavior of defaulting to the highest public level; does not change the shared budget, truncated continuation or error handling.

`gpt-6-luna` is already enabled by default in the revision 43 OpenAI template. This change keeps its config and only adds it, together with Terra, to the pending regression list. The user model list or an error summary cannot prove which revision was loaded, nor prove parameter incompatibility; no failure root cause or fix conclusion is recorded from that this time.

## Verification scope

Real API regression currently prioritizes Providers with top real traffic and available credentials; missing measurements from other entries does not block config maintenance that fits the onboarding scope. The traffic list is provided by the maintainer; rankings must not be guessed from vendor brand popularity. The full requirements of this principle are in [validation spec](./validation.md#真实验证的优先级).

This OpenAI round **made no real API calls**; no model availability, performance or Agent closed-loop pass is recorded. Two keyless files are maintained:

- [OpenAI test Provider example](../../config/provider/regression/providers.openai.example.json): references the current production built-in config, Key empty, credentials filled in only after copying to a private directory.
- [OpenAI pending list](../../config/provider/regression/test-list.openai.json): Luna and Terra each cover text, tools, images, PDF, structured output, output budget, and the six thinking levels on the same architecture question; 1 pass per item, run serially, no extra global output cap.

The image is a pure red square, the PDF carries the fixed marker `ZCODE-PDF-42`; the assets are maintained with the list and do not depend on private files. The executor reuses the Spark product chain; this list is not an executed report and is not automatically added to the current priority regression list. Connection probe behavior is unchanged; OUTPUT-001 does not replace the settings page connection test.

Complete these offline checks before config delivery:

1. Production/test Releases both pass the product Decoder and Resolver; the test config is derived by the existing generation script.
2. Both models' thinking levels and budgets pass the existing Option Map compile and evaluation; Terra capabilities match the official declarations.
3. Existing Provider/model configs stay consistent; explicitly user-set output budgets and thinking levels still take priority over built-in values.
4. The test list can be read by the existing config loader, and the referenced models, cases and assets are valid; missing Keys are explicitly marked untested.

The above only proves config and test preparation are complete; it does not prove user feedback is fixed, nor that revision 44 is live.

2026-11-04 offline check results: both environments passed the product config loader, Decoder/Resolver, six-level Option Map and personal override checks; after removing the new Terra entries and restoring the revision, the JSON matches the maintenance baseline exactly. The 24-item list expands, and both models are recognized as missing Keys. Production/test generation consistency, 27 generation and build engineering cases, Lint, architecture, format and doc link checks passed. This round only changed config and docs; no real API calls, full typecheck or desktop E2E were run; the traffic-priority list still needs the maintainer to provide the actual scope.
