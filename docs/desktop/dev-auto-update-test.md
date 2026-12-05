# Desktop Dev-Mode Auto-Update Verification

## Purpose

Dev mode does not initialize auto-update by default, so daily joint debugging does not accidentally trigger download, install and restart flows. When the auto-update interaction needs verifying, dev-mode auto-update can be enabled explicitly, letting the dev app request the test environment's server-side manifest API directly.

The test environment already provides:

```text
GET /api/v1/releases/electron/manifest
```

So local verification no longer depends on a mock manifest server.

## How to Start

```bash
SPARK_AUTO_UPDATE_DEV=1 \
SPARK_AUTO_UPDATE_DEV_VERSION=3.3.1 \
pnpm dev:desktop:test
```

- `pnpm dev:desktop:test` injects `SPARK_ENV=test`, and the manifest provider requests the test environment endpoint.
- `SPARK_AUTO_UPDATE_DEV=1` explicitly enables auto-update only in dev mode; unset, dev mode keeps not checking for updates.
- `SPARK_AUTO_UPDATE_DEV_VERSION` simulates the current client version, e.g. with the current version compared as `3.3.1`, channel switching can be verified when the test environment stable returns `3.3.2` and preview returns `3.3.3`.

## Behavior Boundaries

- Production builds do not read these dev-mode toggles and still check updates per the packaged config and server-side manifest provider.
- Custom update sources only accept unpackaged dev-mode config; toggles after `--` are always ignored. The update-source security regression runs `node packages/desktop/scripts/auto-update-source-security-smoke.mjs`, using a separate Electron profile and a local HTTP service, checking manifests only, never downloading installers.
- That security fixture explicitly enables the updater's `forceDevUpdateConfig`, so plain Linux Electron can request manifests without `APPIMAGE`; it still keeps each scenario's `app.isPackaged` value and does not change the product's packaged-state judgment. Adding `--appimage` forces the real `AppImageUpdater` in the current Electron host, covering its activation and request path; this is not equivalent to a real Linux install or AppImage file replacement换验收。
- `pnpm --filter @spark/desktop test:auto-update-source-security-smoke` runs all scenarios of the default updater and AppImageUpdater in sequence. CI's `test:auto-update-source-security` uses the existing macOS E2E runner: MRs touching the updater, manifest provider, deep-link parsing, shared endpoint and its export entries are automatically动执行，schedule 流水线也执行；release 目标 MR 和 schedule 使用仅包含此安全检查的独立 CI 配置，不启动打包、发布或业务 E2E；失败阻断，运行证据保留 7 天。该检查不使用已退役的 App 业务单测，不需要完整业务构建或真实账号。
- Dev mode sets `electron-updater`'s `forceDevUpdateConfig` and reads `packages/desktop/dev-app-update.yml` as a local cache init placeholder; the real download URL still comes from the test environment manifest response.
- Clicking "restart to update" in dev mode only restarts the current dev app, verifying the UI state loop; it does not try to let an unpackaged app take over the real installer.
