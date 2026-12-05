# Todo148: Z.AI provider reuses the system Spark icon

Status: 2026-09-15, asset corrected per the Dock screenshot; development and this round's verification done.

## Spec and boundaries

- The user specified the Dock black-background white-Z app icon, not the old `logo-zai.svg` gray-stroke version.
- Copy the existing `packages/desktop/build/icons/128x128.png` as-is into the UI static asset
  `model-provider-zai-app.png`; this size version lacks the Dock large image's extra outer padding. No redrawing, cropping or inversion.
  The UI never references Desktop paths across layers; a unit test verifies the bundled copy is byte-identical to the app source file.
- Cover the existing call sites, provider list, detail title, add template, uniformly through `ProviderLogo`'s `zai` asset mapping;
  no new per-Provider-ID branching, no changes to Built-in JSON, Schema, personal config or model behavior.
- The BigModel blue icon and other brands are unchanged; light and dark themes, desktop and Web share the same static bundled asset, keeping the sizes and the load-failure fallback.
- The source list points at the actually used PNG and the app source path; the old SVG and other entries stay unchanged, and the asset cleanup does not expand.

## Acceptance

- [x] Unit tests confirm Z.AI references the same app PNG in both light and dark themes, the copy byte-identical; BigModel still references its original asset.
- [x] Image accessibility attributes, existing sizes and the load-failure fallback kept; the icon asset check passed.
- [x] Browser-verified the template, nav and detail actually load the PNG, with a screenshot re-review at 390 Chinese light / 1200 English dark; type, lint and architecture checks.

This round only replaced static asset references, with no interaction behavior change; the existing Provider browser pending cases were topped up, and no full remote-control chain acceptance is claimed.

## Verification and re-review (2026-09-15)

- Unit tests red first (4 failed); after the swap, 9 tests across the `providerLogo` / `providerLogoAssets` files passed.
- A Pro isolated copy ran the browser `zai app icon` cases, 2 passed; the template, nav and detail images actually decode to 128×128, with no inversion, page anomaly or extra saving.
- Re-reviewed four template/detail screenshots: both 390 Chinese light and 1200 English dark use the specified black-background white Z.
- Root `pnpm typecheck` and Desktop `typecheck:e2e` passed; `pnpm lint` 0 errors, 42 pre-existing warnings; architecture 0 violations.
- The product code only swapped `ProviderLogo`'s static asset reference; the old SVG, BigModel, config format, Provider ID, interactions and live chain are all untouched.
- The browser cases are still pending; no full Electron / phone shared-host E2E ran. codegraph was unavailable, so no impact scan ran.

## Verification and re-review (2026-09-14)

The following is the historical record of the earlier mistaken SVG pick, and does not mean this round's PNG was accepted.

- Tests first: the 3 new assertions failed under the old PNG reference; after the swap, all 8 tests across 2 files passed.
- Root typecheck passed, lint 0 errors with 42 pre-existing warnings, architecture 0 violations.
- Actually rendered the system SVG and inspected the zoomed image: the original straight-cut endpoints, rounded base plate, gradient and thin stroke all kept.
- Re-review confirmed the system SVG and Built-in config are both unmodified; only the asset reference, source list, tests and this Todo changed.
- No desktop/phone full-page on-device E2E ran; this round used shared component unit tests and asset rendering checks, and does not claim full-page acceptance.
