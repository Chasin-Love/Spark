# Chromium Hardware Acceleration Setting

## Background

The Spark desktop app runs on Electron/Chromium. Some GPU or driver environments can hit white screens, crashes or rendering glitches in GPU initialization, page compositing or WebGL paths. Electron only allows calling `app.disableHardwareAcceleration()` before `app.ready`, so the product switch must be saved as startup-time config and takes effect on the next launch.

## Product semantics

- Setting name: Chrome hardware acceleration.
- Default: on.
- When off: `app.disableHardwareAcceleration()` is called the next time the desktop app starts.
- When on: `app.disableHardwareAcceleration()` is not called, restoring the default Electron/Chromium hardware acceleration behavior.
- After a change, the user must be told to restart the app for it to take effect; this change does not do instant runtime switching.
- This scope does not include syncing the Linux AppImage deep link `.desktop Exec` arguments.

## Implementation boundaries

- The config field is written to the global `AppSettings` and only expresses desktop startup behavior; Web and mobile reading this field produce no platform action.
- Early in startup, `~/.spark/v2/setting.json` is read synchronously from disk, avoiding waiting for `createSettingService().get()` or `app.whenReady()` which would make the call too late.
- On read failure, missing config or invalid config type, fall back to the default (on), without affecting app startup.
- The UI shows the switch only on the desktop settings page; the copy explains that turning off hardware acceleration can avoid some GPU/driver issues and that it takes effect after a restart.

## Verification

- Unit tests cover the settings schema default and patch.
- Unit tests cover startup-time config extraction and the `app.disableHardwareAcceleration()` call boundary.
- Unit tests cover the desktop switch rendering and callback on the settings page.
- Run `pnpm typecheck` and `pnpm lint` when done.
