# Desktop Dev deep link

## Status

- Current-facts spec, dated 2026-09-09.
- Target scenario: run `pnpm dev:desktop:test` first, then click "去 Spark 继续" (continue in Spark) on the live test Share page.
- The live Share page and the `zcode://share/import` protocol stay unchanged.

## Problem boundary

The live Share CTA can only produce a stable `zcode://share/import?code=...`. Protocol handling on macOS is decided by
LaunchServices, which cannot tell which terminal started the project through pnpm.

The current `pnpm dev:desktop:test` launches `node_modules/electron/dist/Electron.app` directly. This raw
Electron bundle's `Info.plist` has no `CFBundleURLTypes`, so the handler registered with the system is
`com.github.electron`, and a cold start or external URL entry may show only the Electron default page.

## Plan

Prepare a local `ZCode Dev.app` bundle only in the macOS Dev launch script:

1. Using the current checkout's Electron runtime as the source, prepare a copy under `.codex-runtime/desktop-dev/`.
2. Modify only the copy's `Info.plist`, writing:
   - `CFBundleIdentifier=dev.zcode.app.development`；
   - `CFBundleName/CFBundleDisplayName=ZCode Dev`；
   - the `zcode` scheme in `CFBundleURLTypes`.
3. Still launch the copy with the `packages/desktop` directory as Electron's dev entry, keeping Vite, HMR,
   `ELECTRON_RENDERER_URL`, `SPARK_ENV`, and the existing single-instance lock semantics.
4. The existing main process keeps calling `registerDeepLinkProtocol`; since the current process now comes from the Dev bundle carrying the
   `zcode` declaration, LaunchServices registers the Dev bundle, not raw Electron.
5. `open-url`, `second-instance`, ShareImport delivery, and import persistence logic are unchanged.

## Event order

```text
pnpm dev:desktop:test
  -> dev.mjs 等待 main/host/preload/Vite 就绪
  -> 准备 Spark Dev.app + Info.plist(spark)
  -> 从 Dev.app 启动 Electron packages/desktop
  -> main 注册 spark 默认 handler
  -> 浏览器点击 spark://share/import?code=...
  -> macOS open-url / second-instance
  -> 现有 Desktop ShareImport 路由
```

## Runtime boundaries

- Only the unpackaged macOS Dev runtime changes; Windows/Linux keep their current launch path.
- `pnpm dev:desktop:test` keeps using the test environment endpoint; `pnpm dev:desktop`'s production
  endpoint semantics are unchanged.
- This fix guarantees the "click the live page after Dev is already running" scenario. A macOS cold start with Dev not running still needs
  a separate packaged launcher, outside this minimal fix's scope.
- `node_modules/electron` is not deleted or overwritten; the generated `.codex-runtime/` is only a rebuildable local artifact.

## Acceptance criteria

1. The `pnpm dev:desktop:test` launch log records the Dev bundle path and successful `zcode` registration.
2. macOS LaunchServices' `zcode` handler points at `dev.zcode.app.development`, not
   `com.github.electron`。
3. The live Share page still shows the original CTA and the original `zcode://share/import` href.
4. Clicking the CTA with Dev already running shows no Electron default page, and the existing Dev window receives `ShareImport`.
5. The Dev endpoint is `https://zcode.z.ai`, and import requests match the page environment.
6. The existing deep-link parser/route unit tests keep passing.
