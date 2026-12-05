# Model Provider Presets

## Current boundaries

- Auto-refreshed preset providers only include the current Z.ai and BigModel API Key, Coding Plan, and Start Plan entries.
- The `default-*` custom provider templates have been removed; refreshing preset providers no longer fills in default templates for OpenRouter, Moonshot, MiniMax, DeepSeek, MiMo, Qwen, and similar.
- codex/claude/gemini official OAuth is no longer a model provider settings entry and no longer exposes model provider service RPCs.

## Remote model capability backfill

- `client/configs.builtinModels` delivers official model facts reusable by model ID, not only for builtin providers.
- After each preset provider sync completes, every provider can fetch remote `reasoning` and `modalities` backfill for its existing models by model ID, including Start Plan and user-created custom providers; this chain never adds or removes models.
- Model IDs match on the full string after `trim + lowercase`; no alias, prefix/suffix, substring, or fuzzy matching, and a hit still keeps the model ID from the local provider.
- `reasoning` follows a fill-only rule: use the remote fact when the local value is absent, and keep the local value fully when already configured. `modalities` merges per input/output side when `modalitiesConfigured !== true`; once the user explicitly configures it, the local value is fully kept. This chain never overwrites context window, max output tokens, or other local model metadata.
- Start Plan's model set is still decided by billing/balance entitlement; the generic backfill only enriches models the plan already has and must not expand the plan's selectable range from `builtinModels`.

## GLM default models

- The default GLM model list for Z.ai / BigModel API Key preset providers is fixed as: `GLM-5.2`, `GLM-5-Turbo`.
- The default GLM model list for Z.ai / BigModel Coding Plan preset providers is fixed as: `GLM-5.2`, `GLM-5-Turbo`.
- The Start Plan free-entry model list is fixed as: `GLM-5.2`, `GLM-5-Turbo`.
- The Z.ai / BigModel API Key entry lets users customize a model's context window; the user's saved explicit value wins over the preset default, and the settings page and `config.json` must stay consistent.
- The Z.ai / BigModel Coding Plan and Start Plan entries let users manually append model configs; locally saved user models only express client-selectable models and do not change server-side plan entitlement, whitelist, or quota checks.
- In the Z.ai / BigModel Coding Plan and Start Plan entries, `GLM-5.2`'s context window is fixed at `1_000_000`, and the settings-page model list uniformly uses English compact token notation (such as `128K`, `1M`).
- The default list order is the preferred display order for the UI and model selection; remote or local sync logic must not re-insert already-managed legacy GLM models into the default list.
- `GLM-5.1` no longer enters the default model selection for Z.ai / BigModel API Key, Coding Plan, or Start Plan.

## Start Plan naming

- The fixed display name of `builtin:zai-start-plan` is `Z.ai - Coding Plan`.
- The fixed display name of `builtin:bigmodel-start-plan` is `BigModel- Coding Plan`.
- Chinese names or `Start Plan` names persisted by older versions are read only as historical data; the display layer must normalize to the fixed names above.
- In the Chinese UI's purchase-entry banner, the Start Plan entry title shows as "体验套餐" (trial plan); the English UI keeps showing `Start Plan`.

## Coding Plan details page

- With Coding Plan active, the details page keeps URL, Models, and other config content; Models allows manual additions, and clicking the status card's upgrade entry only opens the purchase flow without replacing or hiding the config area below.
- When logged out, unconnected, not subscribed, still querying, or entitlement fetch failed, the details page shows only the Coding Plan status card and a hint banner below, not API Key, URL, Models, or other config content, to avoid misleading a managed plan entry into looking like a manual config entry. A pending Start Plan (`pending`) likewise shows no Models: the plan card shows the activation schedule, and the model area only appears after the entitlement is actually usable.
- When BigModel is logged out, the details page shows no trial-plan title or trial-quota description, only three full-width entry banners below the status card: "Start Plan", "个人套餐" (personal plan), and "团队套餐" (team plan). Start Plan uses the Start Plan quota banner's soft green accent background; the personal and team plans use Pro blue and Max gold respectively, with the same top-left radial gradient direction as Start Plan, each containing a bare icon, title, description, and right arrow. If the 150% quota campaign config is available, the logged-out personal and team plan entry titles both show the compact campaign badge.
- When BigModel is logged in but neither Start Plan nor Coding Plan has entitlement, the details page shows no trial-plan title or trial-quota description, only two full-width entry banners below the status card: "个人套餐" (personal plan) and "团队套餐" (team plan). The personal and team plans use Pro blue and Max gold respectively, with the same top-left radial gradient direction as Start Plan, each containing a bare icon, title, description, and right arrow.
- In Upgrade Coding Plan, non-clickable plan action buttons uniformly use the outline disabled style; purchasable / upgradable / renewable buttons keep the default primary button style. Sold out, current plan, already included, not purchasable, and billing cycle not selectable all count as outline disabled.
- When BigModel is logged in and enterprise plan pricing has returned, the team entry no longer shows a single generic "团队套餐" (team plan) banner; it reuses the Upgrade Coding Plan team plan grouping to render multiple team banners, such as "标准版" (standard) and "高级版" (premium), with prices from the corresponding team plan products. When logged out or team pricing is not yet available, the single "团队套餐" guide entry stays.
- The personal plan entry banner must show the sold-out state up front when logged in and the purchase token is available; when all personal plan products are `soldOut`, the former price position shows "暂时售罄" (temporarily sold out) instead of the lowest price. When logged out, no sold-out state shows and the normal entry with price fallback stays.
- Z.ai currently has no team plan, so the purchase panel and details entry show only the personal plan, with no team plan entry.
- BigModel team plan list cards express the selected state only through border and background, with no "已选择" (selected) text label.
- With Start Plan or Coding Plan active, clicking upgrade or opening the purchase panel does not collapse the today's-balance and remaining-quota usage cards below the status card (5h, 1w, Tool, etc.); the purchase action only appends the purchase panel.
- With Coding Plan active, the 5h, 1w, and MCP remaining-quota cards below the details-page status card must show the API-returned `nextResetTime`, reusing the sidebar remaining-quota time format: 5h shows date-time and omits the date when it is today; 1w and MCP show the date.

## Legacy data migration

Reading the local provider store cleans up legacy `default-*` providers:

- Empty `apiKey`: treated as never enabled by the user, deleted directly.
- Non-empty `apiKey`: treated as an existing user custom config, kept as an ordinary custom provider, no longer enjoying default template ordering or auto-backfill.

Refreshing preset providers only updates builtin provider metadata; an ordinary preset refresh never implicitly modifies a user's API Key.
