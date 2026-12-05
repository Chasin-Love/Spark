# Desktop Main Window Size

## Spec

- The desktop main window is created uniformly by `createBrowserWindow` in `packages/desktop/src/main/desktopWindowChrome.ts`.
- On first launch or with no valid history state, the default window size stays `1200x800`.
- After the user resizes the main window, desktop saves the most recent non-maximized window width/height at the end of a short debounce; after a full exit and relaunch, it restores the most recent fully persisted size.
- The maximized state and the normal window size are saved separately: after exiting maximized, the next launch first creates the window at the most recent normal size, then restores maximization, avoiding the maximized screen size polluting the normal window size.
- A restored size must be finite positive integers, clamped to the current primary display's available work area; when the history value is missing, corrupted or below the window minimum size, it falls back to the default size. After the display, resolution or scale factor changes, no main window larger than the current work area may be created.
- The user can drag to resize the window, and the height must not go below `640px`, so a 1280x720 desktop environment, whose usable height is under 768px, can still resize the window, while keeping the main workspace, top bar and bottom input area basically usable.
- The minimum width stays `480px` for compatibility with narrower desktop windows; the mobile Web side does not reuse the Electron `BrowserWindow` constraints.
- The window size state is an app-global desktop setting, not isolated by workspace, remote session or window ID; Web, phone `/remote`, auxiliary windows and task restore state never read or write this field.

## Implementation

- The Electron `BrowserWindow` constructor parameter `minHeight: 640` bounds the desktop main window resize floor.
- At startup the main process reads and validates `desktopWindowSize` from `setting.json`; after window creation it listens to resize/maximize/unmaximize events and asynchronously writes stable state back to the settings service; continuous resizes use a short debounce, and maximized-state changes flush immediately. A window close only cancels an untriggered resize debounce and starts no new size write; the full app-exit phase also creates no size writes, avoiding async tasks still holding `setting.json.lock` after the exit barrier completes. When the user exits immediately before the resize debounce finishes, the last unpersisted size may be dropped.
- This constraint only applies to the desktop main window, not the Web side, phone `/remote`, or non-resizable auxiliary dialogs.

## Impact Brief

| Field | Value |
| --- | --- |
| Developer intent | Restore the user's last adjusted main window size after a full Spark restart |
| Capability | Desktop main window size persistence |
| Change layer | persistence / recovery |
| Operating mode | planning |
| Primary seeds | `createWindow`、`createBrowserWindow`、`AppSettings`、`createSettingService` |
| Out of scope | window position, per-window independent sizes, auxiliary windows, Web/phone |

| User scenario | UI entry | Display owner | Commit action | Authority/persistence | Mode boundary |
| --- | --- | --- | --- | --- | --- |
| Restart the app after adjusting | Electron main window edge / system maximize control | Electron `BrowserWindow` | update settings after resize/maximize/unmaximize | the app-global field of `~/.spark/v2/setting.json` | packaged/dev Desktop main only; Web/phone do not participate |

### Must-preserve invariants

- Restoring the size must not lengthen the Local Host, renderer or workspace restore critical path; a settings read failure keeps using `1200x800`.
- Windows maximize chrome notifications still belong to the existing maximize/unmaximize listeners; size persistence does not change the renderer protocol.
- The desktop continuous and phone replayable chains, workspace identity and task/session snapshots are all unaffected.
- All file IO keeps going through the async settings service; no synchronous file API runs inside Electron resize callbacks.

## Accepted Cases

| Case | Setup | Action | Assertion |
| --- | --- | --- | --- |
| WINDOW-SIZE-01 | no history size | create the main window | use `1200x800` |
| WINDOW-SIZE-02 | valid historical normal size | restart and create the main window | restore the historical width/height via constructor params |
| WINDOW-SIZE-03 | historical size exceeds the current primary work area | restart and create the main window | width/height clamp to the work area, never below the window minimum |
| WINDOW-SIZE-04 | exited maximized after a normal size | restart and create the main window | create at the normal size, then call maximize |
| WINDOW-SIZE-05 | resize/maximize/unmaximize | wait for the persistence callback | save the non-maximized width/height and the separate maximized state |
| WINDOW-SIZE-06 | main window already created | window close or app exit preparation triggers | start no new window-size settings write |
