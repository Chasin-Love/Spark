# Auto-update Temporary Baseline (historical approach)

## Current Status

New desktop packages check for updates through the server manifest endpoint by default. When CI uploads to OSS it only writes versioned static artifacts:

```text
<path-prefix>/<version>/macos-arm64/
<path-prefix>/<version>/macos-x64/
<path-prefix>/<version>/windows-x64/
<path-prefix>/<version>/windows-arm64/
<path-prefix>/<version>/linux-x64/
<path-prefix>/<version>/linux-arm64/
```

Inside the versioned platform/arch directory, a single `latest.yml` with localized notes, the installer and the `.blockmap` are uploaded together. electron-builder is pinned to `detectUpdateChannel: false`, so prereleases also generate the unified `latest.yml`, and the release channel is decided by the server manifest. Staged and full rollout are controlled only through the release API's `status=3` / `status=1`; CI no longer盖 `/update` 或 `/update-insider` 这类 stable feed，也不再支持 `SPARK_STABLE_UPDATE_FEED_ROOTS` 发布开关。

## Historical Background

Old desktop builds relied on the electron-updater generic feed. Installed old packages read the generic stable feed written into the bundled `app-update.yml`; for example the macOS arm64 main feed is:

```text
https://${CDN_DOMAIN}/${OSS_PATH_PREFIX}/update/mac/arm64/latest-mac.yml
```

To keep `2.0.0` old packages from being pushed straight to `3.0.x`, `/update-insider/<platform>/<arch>/` was used as a temporary baseline feed, with the release stage overwriting one or more feeds to switch traffic.

This mechanism has been removed from the current CI main chain. If old packages still need compatibility, use a separate emergency release action or the old feed ops process; do not rely on the current release pipeline to auto-refresh the feed.

## Current Replacement

- New clients: use `GET /api/v1/releases/electron/manifest`; the server returns a stable or preview version by `platform`, `device_mid` and `channel`.
- Staged rollout: the CI publish stage sends `status=3`; the server decides by its `device_mid` policy whether to return the preview version.
- Full rollout: the CI promote stage sends `status=1`; the server stable manifest returns the same versioned CDN files.
- Old generic feed: kept only as a diagnostic, emergency or historical compatibility entry; not auto-uploaded by current CI.
