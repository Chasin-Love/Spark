# Linux Arch pacman package

## Goal

Build an additional Arch Linux native installer `.pkg.tar.zst` for Linux x64/arm64, reusing the existing Electron Builder app content; AppImage stays the main Linux auto-update artifact, and deb/rpm are unchanged.

## Boundaries

- This stage publishes no PKGBUILD/AUR source recipe; `.pkg.tar.zst` is generated directly by Electron Builder.
- No change to the app runtime, protocols, Agent, remote control or the auto-update protocol.
- The pacman package is a download/install distribution artifact, not the primary update artifact of `latest.yml`.

## Build and release chain

```text
Linux x64/arm64 CI
        |
        v
electron-builder
  |       |       |       |
AppImage deb     rpm     pacman (.pkg.tar.zst)
  |       |       |       |
  +-------+-------+-------+--> artifact collect -> upload -> release validation
        |
        +--> latest.yml primary path remains AppImage
```

## Package contract

- The filename follows the existing naming: `Forge-<version>-linux-<arch>.pkg.tar.zst`.
- The package name uses the same flavor-isolated name as deb/rpm, so Preview/Production never overwrite each other.
- The pacman dependencies are generated from the configured Arch official-repo runtime dependency list (gtk3, nss, libxss, libxtst, libnotify, alsa-lib, mesa, xdg-utils); install, launch and uninstall smoke tests are planned on Arch x64/arm64.
- `.pkg.tar.zst` enters the CI artifact manifest, OSS upload and release metadata, but does not replace the AppImage update path.

## Client auto-update contract (revised 2026-09-16)

ZCT-2100231841920471040: when 3.12.1 in the Ubuntu deb install form downloaded 3.12.2, the old filter deleted the deb and left only the AppImage; DebUpdater could not find the file and threw reading `fileInfo.info`. The old convention "Linux only supports auto-update via AppImage" was wrong and is now replaced.

- macOS, Windows and Linux install forms all follow electron-updater's download, verify and install flow; Linux no longer uniformly deletes deb/rpm/pacman.
- The current updater instance is the single source of truth for the install type; ManifestUpdateProvider only picks a same-type artifact for the Linux updater, never reading package-type separately or maintaining a second platform state. AppImageUpdater maps to `.AppImage`, DebUpdater to `.deb`, RpmUpdater to `.rpm`, PacmanUpdater to `.pkg.tar.zst` (compatible with `.pacman`).
- When the manifest lacks the current install type, fail explicitly at the parsing boundary; the updater's fallback must never mis-pick another format. A missing package means an incomplete release, not that this install form does not support updates.
- The suffix is judged from the URL pathname, supporting absolute/relative addresses, query parameters and letter case; the real download URL and checksum are kept.
- PacmanUpdater still generates cache paths by the old `.pacman` suffix; `.pkg.tar.zst`'s `info.url` uses the actual filename, so the full URL never gets spliced into the cache path; the network download URL is unchanged.
- macOS/Windows keep the original manifest parsing semantics, with the downloader choosing zip/exe; no change to the update channel, download timing, permissions, install commands, UI or the phone remote-control chain.

```text
Server full manifest → current updater instance decides the install type → same-type file → download/verify → original platform installer
                                             └─ missing same-type package: fail explicitly, no cross-format fallback
```

Acceptance: tests must run the Linux install-type matrix on any dev machine, covering mixed manifests, single-type manifests, missing types, absolute/relative URLs, query, checksums and Pacman cache paths; macOS/Windows original parsing behavior is regressed. Field logs and failing tests come before the fix, and asserting the filter alone is forbidden. Real privileged installs still need the corresponding system's distribution-package smoke verification.

## Risks and acceptance

- Artifact collection, shared directory cleanup, OSS glob and release validation must recognize the compound suffix `.pkg.tar.zst`.
- Source code, source maps, keys or CI credentials must never enter the package; the existing app.asar trimming policy applies.
- Verify the pacman package's architecture, dependencies, desktop entry, `forge://` protocol registration, and package identity when coexisting with deb/rpm.
