# Todo145: OpenRouter Messages Reasoning Parameter Fix

Status: implemented and re-reviewed, recorded after the fact; code commit `2d622900ce`.

## Cause and Scope

On Air, GLM-5.3 sent `thinking.type=enabled` to OpenRouter Messages without
`budget_tokens`, violating the server protocol. Full decision and evidence in
[OpenRouter request contract](../../../openrouter-reasoning-request-contract.md).

- [x] GLM, DeepSeek, Kimi K2, Qwen and MiMo use adaptive + effort on OpenRouter Messages.
- [x] The off level stays disabled; no artificial fixed budget, no changes to other providers or API formats.
- [x] Personal overrides and the existing Claude, GPT and Kimi K3 dedicated rules are kept.
- [x] Published config parsing and real SDK wire: 221 tests pass; type, lint, format and architecture checks pass.
- [x] On Air, adaptive requests for GLM-5.3, GLM-5.3-Flash and DeepSeek 4.1 Flash succeeded.

Fable's failure is a region restriction, not this reasoning-parameter issue; do not bypass region restrictions and do not widen the fix.
Not every model was called live one by one, and the remote config was not published.
