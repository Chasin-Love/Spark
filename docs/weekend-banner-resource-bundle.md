# Weekend Banner resource bundle

## 2026-09-12 production workspace migration

Banner / Hero sources, templates, data samples, and packaging tools moved to a standalone local workspace
`/Users/dev/Projects/zcode-marketing-resources` (no Git), and this App repo no longer maintains the resource production directory.
The current entry is that workspace's README.md; the resources live in packages/weekend-banner and packages/weekend-hero,
and products land in dist/<package>/<version>/. Run `npm test`, `npm run check`, `npm run test:browser`, `npm run build`.
The original full directory and old protocol drafts are kept in that workspace's archive/app-cleanup-20260912-qJ2R6s;
the two deleted Git-tracked old ZIPs were additionally saved from the pre-cleanup HEAD into the archive's tracked-baseline/.
Only production resources were cleaned up; the App protocol, resource download/cache, UI, polling, reporting, and test fixtures are unchanged.
The following are historical visual conventions; package version numbers no longer represent the new workspace's build versions, and releases must use the new product metadata.json's digest.

The Banner package no longer draws the "领取 / Claim" button or consumes ctaZh/ctaEn, and the model description uses the freed width. Whole-Banner clicks and the top-right close are still owned by the App; the package adds no event handling. The new package outputs as weekend-banner-v3.zip, keeping the existing v2 file.

The Hero v4 replay button matches the App close button's size: 24×24px with a 12×12px icon; mouse hover shows no outline. The default transparent background, white 70% icon, and original hover light-white background stay unchanged, and keyboard focus-visible keeps its own focus indicator. Only the Hero package changed; Banner, the App close button, and replay behavior are untouched.

## 2026-09-11 quota rules update

Hero v4 and Banner share the in-package quota.js, reading init.data.zcode_plan.entitlements directly.
Only non-negative finite grant_units of model_usage with period=one_time/daily join the calculation.
When one-time entitlements exist, only one-time is summed; otherwise daily entitlements are summed, shown as Tokens / 天 or Tokens / day.
Unknown periods never participate, and empty entitlements are 0; without zcode_plan, the old explicit copy data stays compatible.
The model description/entitlement list only shows the currently selected period, keeping daily quotas out of one-time display.
Banner keeps the 18px number font with full thousands-separated digits, no compact units, no truncation, no scaling.
App claiming, reporting, and actual quotas are unchanged.
The Hero source now lives in the standalone workspace's packages/weekend-hero; the historical resource directory is archived, and releases must upload the new ZIP and update the URL/SHA.
Each Hero entitlement detail row's amount is abbreviated per language (10亿 / 1B), while the top total and Banner numbers keep full digits.

Source: the Find lower-left banner task's final editable template (campaign name 12px).
Product: the ZIP under the standalone workspace's `dist/weekend-banner/<version>/`, entry `index.html`.

The package keeps the brand SVG, blue glow, quota, and model description; it is not an image collection and carries no template editor.
The outer frame is 96px high, with border and radius provided by the App; the package adapts to the 94px content area and variable width.
The package draws no close button and performs no click actions or reporting; the App's close action handles closing.
It stays a static visual with no external dependencies, storage, network requests, or self-driven animation.

```text
download ZIP / verify SHA → App unpacks → sandbox iframe
  → init(theme,locale,data,instanceId) → draw → ready
  → theme / resize → redraw
  → destroy → cleanup
```

Reuses `zcode-cloud-hero-v1`. With visibility/reducedMotion there is no animation to pause; it stays static.
It only accepts parent messages and the current instanceId; all configurable text is escaped before drawing.
args supports titleZh/titleEn, amountZh/amountEn, modelsZh/modelsEn, and unit; old cta fields are ignored.
When unconfigured, the original template sample (100亿 / 10B) is used; these are display samples, not the user's live entitlements.
`args.zcode_plan.entitlements` automatically adapts to model_usage entitlements: one-time first, same-period summed,
the total shown in full thousands-separated digits, and show_name generating the selected period's model description.
An existing plan with no valid entitlements shows 0, never falling back to the sample amounts. Explicit amountZh/amountEn and modelsZh/modelsEn
win over the plan; without a plan, the App's amountValue/amountUnit fields are also supported.
Longer copy reuses the original template's ellipsis; space is reserved at the top right for the App close button.

Verification: run `npm run test:browser` in the standalone workspace, covering isolated iframe ready,
Chinese/English × light/dark themes, data escaping, variable width, cleanup, and page errors; no real claim API is called.
The delivery data CDN URL is a placeholder and must be replaced after upload; live campaigns are never modified automatically.
