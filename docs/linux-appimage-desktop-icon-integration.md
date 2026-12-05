# Linux AppImage Desktop Icon Integration

## Background

Running a Linux AppImage directly does not reliably write a system-level `.desktop` file and hicolor icon theme the way a deb package does. Some desktop environments' taskbars/Docks do not rely only on Electron `BrowserWindow.icon`; they also match running windows via the `.desktop` `Icon` and `StartupWMClass`, so a directly-run AppImage may show the default icon.

## Goal

- Only improve the directly-run Linux AppImage experience, without affecting deb, Windows, macOS, local development or the remote-control chain.
- Refresh the user-level `zcode.desktop` at startup so the `zcode://` protocol callback keeps pointing at the current AppImage path - the user-level file is only written when no system-level `zcode.desktop` regular file exists in `XDG_DATA_DIRS` (default `/usr/local/share:/usr/share`); when a system-level entry exists (rpm/deb installed), skip the user-level write and icon install to avoid shadowing the system install, which also cleans up entries carrying `Comment=ZCode Desktop App` 标记的遗留用户级条目（详见 `docs/desktop/linux-appimage-deep-link.md`）。
- At startup, install the bundled 512x512 PNG into the user-level hicolor icon theme, raising the chance that `Icon=zcode` is hit by the taskbar/Dock.

## Implementation

When a packaged Linux build starts, `registerDeepLinkProtocol` receives the current bundled 512x512 icon path. `registerLinuxDeepLinkProtocol` prefers `XDG_DATA_HOME` when resolving the user data dir, falling back to `~/.local/share` when unset. Only when the `APPIMAGE` environment variable is detected, the icon source file exists, and no system-level `zcode.desktop` exists in `XDG_DATA_DIRS`通文件时，才写入：

```text
$XDG_DATA_HOME/icons/hicolor/512x512/apps/zcode.png
$XDG_DATA_HOME/applications/zcode.desktop
```

After writing, refresh on a best-effort basis:

```text
gtk-update-icon-cache -f -t $XDG_DATA_HOME/icons/hicolor
update-desktop-database $XDG_DATA_HOME/applications
xdg-mime default zcode.desktop x-scheme-handler/zcode
```

When a refresh command is missing, fails or times out, only log a `warn`. External commands must set short timeouts; skip `gtk-update-icon-cache` when the icon has not changed; app startup must never be blocked without bound.

Core deep link registration must run before icon installation. Icon installation is optional desktop integration: failures creating directories, reading files, copying or refreshing caches may only degrade to a `warn` log, never blocking `.desktop` writing or the `xdg-mime` protocol association.

## Boundary

This capability cannot guarantee the taskbar icon shows on 100% of Linux desktop environments. Wayland/X11, GNOME/KDE/other Docks, running the AppImage straight from a terminal and icon cache policies all affect matching. For stable desktop integration, the deb package remains the preferred path.
