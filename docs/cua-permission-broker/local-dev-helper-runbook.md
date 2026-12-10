# Local eval Computer Use Helper (dev build) - Runbook

> This note records key facts about the dev Helper build. The dev Helper build script
> (`scripts/build-cua-helper-app.mjs`) and the stable signing identity tool
> (`scripts/ensure-cua-helper-dev-identity.mjs`) both live in this repo (z-code);
> the producer (forge-cua) repo has separate eval-side notes under `docs/cua-permission-broker/`.

## Stable TCC authorization (one-time setup, no re-authorization per rebuild)

**Problem**: the dev Helper's CDHash changes on every rebuild, so macOS treats it as a new app and demands Accessibility + Screen Recording
be granted again: every iteration needs manual authorization, slowing development badly.

**Solution** (z-code repo `scripts/ensure-cua-helper-dev-identity.mjs`): create a self-signed
certificate `forge-cua-helper-dev` once, store it in the login keychain, and sign all dev Helpers with it from then on →
the designated requirement anchors the certificate public key (stable) instead of the CDHash → **TCC authorization persists across rebuilds**.

**Standard flow** (new machine / first time):

```bash
# ⚠️ 必须在本地 GUI 终端（Terminal/ghostty）跑，SSH 会话会被 macOS 拒绝
#    （"User interaction is not allowed"——keychain 写操作要求 GUI audit session）
cd <z-code 仓> && node scripts/ensure-cua-helper-dev-identity.mjs
# 弹出信任对话框时点「始终信任」。之后 rebuild 永远不再弹 TCC 授权。
```

**Cooperative flow for SSH/agent sessions** (pinned 2026-08-16):

1. From any session (including SSH), run `node scripts/ensure-cua-helper-dev-identity.mjs` once:
   it generates the key and **persists** it to `~/.spark/cua-helper-dev-identity/`, then the import
   fails with precise guidance (`import_needs_gui_session`).
2. The user runs `node scripts/ensure-cua-helper-dev-identity.mjs --reimport` in a **local GUI terminal**: it reuses the same key persisted in step 1 (no regeneration) and completes import + trust.
3. After that, `pnpm build:cua-helper:dev` (= `build-cua-helper-app.mjs --allow-unsigned-launcher-local-dev`) signs with the stable identity automatically; the build output no longer shows
   the adhoc warning. Note: bare `pnpm build:cua-helper` has no dev flag and takes the release
   artifact path (adhoc temporary packaging, later re-signed with Developer ID), and does not use the dev identity.

**Safeguards** (pinned at the same time):

- The build script by default **refuses to produce** an adhoc dev build when signing with the stable dev identity fails (prompting
  the one-time fix command instead); to deliberately go adhoc temporarily, explicitly set `SPARK_CUA_HELPER_ALLOW_ADHOC=1`
  (the script also prints a warning that TCC authorization will not persist).
- `SPARK_CUA_ADDON_PATH=<producer>/build/Release/ax_native.node` lets a producer
  worktree's freshly built addon go straight into the helper package: otherwise the build silently uses the consumer's
  **old addon** in `node_modules` (compiled at the pinned commit), so a producer native fix
  never enters the package, costing a wasted round of TCC authorization to discover (actually hit on 2026-08-16).

## Native module: sharp is now correctly packed into the dev Helper (wave-10)

The dev Helper now stages the `sharp` native prebuild into
`Forge Computer Use Dev.app/Contents/Resources/node_modules/` (mirroring the product-side D-018 approach).
`require('sharp')` returns a function; the RGBA→resize→JPEG functional pipeline passed on-device verification.

- Fix script: `scripts/build-cua-helper-app.mjs` (z-code-toolset repo).
- Previous symptom: `require('sharp')` failed inside the dev Helper, so the screenshot backend could not run resize / encode.
- Verification standard: wave-10 on-device test, functional RGBA→resize→JPEG pipeline passed.

> Historical background: product-side D-018 (commit `f811c910fd`, `fix(desktop): package sharp into Forge.app for product CUA server`) already packed sharp into the product Helper; wave-10 ported
> the same staging logic into the dev Helper build script, eliminating the dev / product difference on sharp.
