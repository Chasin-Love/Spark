# Local evaluation Computer Use Helper (dev build) - Runbook

> This note records key facts about the dev Helper build. The dev Helper's build scripts, SEA packaging,
> and TCC persistence flow all live in the z-code-toolset repo; for the full flow see z-code-toolset's
> `docs/refactor-port-specs/DEV-HELPER-TCC-RUNBOOK.md` and
> `docs/cua-permission-broker/`. This file only registers cross-repo-visible changes that affect evaluation.

## Stable TCC authorization (one-time setup, no re-authorization per rebuild)

**Problem**: after every dev Helper rebuild the CDHash changes, macOS treats it as a new app, and demands
Accessibility + Screen Recording again; every dev iteration round needed manual authorization, badly slowing things down.

**Solution** (z-code repo `scripts/ensure-cua-helper-dev-identity.mjs`): create a self-signed
certificate `forge-cua-helper-dev` once and store it in the login keychain; all dev Helpers are signed with it from then on →
the designated requirement anchors the certificate's public key (stable) instead of the CDHash → **TCC authorization persists across rebuilds**.

**Standard flow** (new machine / first time):

```bash
# ⚠️ 必须在本地 GUI 终端（Terminal/ghostty）跑，SSH 会话会被 macOS 拒绝
#    （"User interaction is not allowed"——keychain 写操作要求 GUI audit session）
cd <z-code 仓> && node scripts/ensure-cua-helper-dev-identity.mjs
# 弹出信任对话框时点「始终信任」。之后 rebuild 永远不再弹 TCC 授权。
```

**Cooperative flow for SSH/agent sessions** (cemented 2026-08-16):

1. In any session (SSH included), run `node scripts/ensure-cua-helper-dev-identity.mjs` once;
   it generates the key and **persists** it to `~/.spark/cua-helper-dev-identity/`, then the import
   fails with precise guidance (`import_needs_gui_session`).
2. The user runs `node scripts/ensure-cua-helper-dev-identity.mjs
   --reimport` in a **local GUI terminal**, reusing the same key persisted in step 1 (not regenerating), completing import + trust.
3. From then on, `pnpm build:cua-helper` signs with the stable identity automatically; build output no longer shows adhoc warnings.

**Guards** (cemented at the same time):
- When the build script falls back to adhoc signing, it prints a conspicuous yellow warning (explaining the TCC consequence + the one-time fix
  command); tests can silence it with `SPARK_CUA_HELPER_QUIET_ADHOC=1`.
- `SPARK_CUA_ADDON_PATH=<producer>/build/Release/ax_native.node` lets the producer
  worktree's freshly-built addon go straight into the helper package; otherwise the build silently uses the consumer
  `node_modules`' **old addon** (compiled at the pinned commit), the producer native fix
  never enters the package, and it takes a wasted round of TCC authorization to notice (actually hit on 2026-08-16).

## Native module: sharp is now correctly packaged into the dev Helper (wave-10)

The dev Helper now stages `sharp`'s native prebuild into
`Spark Computer Use.app/Contents/Resources/node_modules/` (mirroring the product side's D-018 approach).
`require('sharp')` returns a function; the RGBA→resize→JPEG functional pipeline passed on-device verification.

- Fix script: `scripts/build-cua-helper-app.mjs` (z-code-toolset repo).
- Previous symptom: `require('sharp')` failed inside the dev Helper, so the screenshot backend could not run resize / encoding.
- Verification basis: wave-10 on-device test, functional RGBA→resize→JPEG pipeline passed.

> Historical background: product-side D-018 (commit `f811c910fd`, `fix(desktop): package sharp into
> Spark.app for product CUA server`) already packaged sharp into the product Helper; wave-10
> ported the same staging logic into the dev Helper build script, eliminating the dev / product difference on sharp.
