# Linux AppImage Deep Link Callback

## Background

Linux `.deb` / `.rpm` installers register the `zcode://` protocol through a system-level desktop entry, so the login callback reliably returns to the installed app. A directly-run AppImage has no fixed install entry, so Spark writes a user-level `~/.local/share/applications/zcode.desktop` at startup, letting the post-login `zcode://...` reach the current AppImage (provided no system-level entry with the same ID exists, see below文"与系统安装共存"）。

A user on Ubuntu 24.04 + NVIDIA found: manually starting the AppImage with flags like `--no-sandbox`, `--disable-gpu`, `--use-gl=swiftshader` opens the window and login page fine; but after the browser callback triggers `.desktop Exec`, the system launches a second time via the bare AppImage path, missing these flags, and the process crashes during Electron sandbox/GPU initialization, leaving the app stuck on "waiting for brow览器回调”。

## Approach

- Only in the AppImage scenario, use the `APPIMAGE` environment variable as the protocol handler executable; the precondition is no system-level same-ID entry (when present, skip the user-level write, see "coexisting with system installs").
- In the AppImage scenario, keep a small set of safe startup flags from the current `process.argv` that affect Electron/Chromium startup success, writing them into `.desktop Exec`.
- `.deb`, dev mode and plain binary installs keep writing the bare executable, not copying the current argv.
- Do not persist one-off or sensitive parameters like the deep link URL, workspace path, debug port or user data directory.

Flags currently allowed to persist:

- `--no-sandbox`
- `--disable-gpu`
- `--disable-software-rasterizer`
- `--use-gl=...`
- `--use-angle=...`
- `--disable-features=...`
- `--enable-features=...`

## Coexisting with System Installs (rpm/deb)

A user-level desktop entry always wins over a system-level same-ID entry in XDG resolution (`~/.local/share/applications` before `/usr/share/applications`). Historically, a user-level `zcode.desktop` written by an old AppImage keeps shadowing `/usr/share/applications/zcode.desktop` after the user migrates to rpm/deb, breaking shortcuts and `zcode://` 回调仍指向旧 AppImage（文件还在时）或直接失效（文件被删后）。为此注册逻辑按以下优先级工作：

1. At startup, probe for a system-level `zcode.desktop` per `XDG_DATA_DIRS` (default `/usr/local/share:/usr/share`); it **must be a regular file** to count as a valid system entry.
2. **When a system-level entry exists**: an AppImage run no longer writes the user-level same-name entry or user-level icons, avoiding re-shadowing the system install; system install forms like rpm/deb clean up leftover user-level entries written by this app when they run. Ownership is recognized by the `Comment=ZCode Desktop App` marker line - only entries carrying that marker are deleted; user hand-written custom `zcode.desktop` files (no marker, unreadable, or ownership unconfirmable) are always kept.
3. **When no system-level entry exists**: the original AppImage user-level registration behavior is unchanged.

Cleanup and read failures only log a `warn` degradation, never blocking `update-desktop-database` / `xdg-mime` protocol registration.

## Boundaries

This only fixes the AppImage protocol callback losing second-launch parameters; it does not change OAuth state routing, single-instance forwarding or `.deb` protocol registration semantics. If a user environment still needs `chrome-sandbox` SUID or `libfuse2`, the install docs need a separate note.
