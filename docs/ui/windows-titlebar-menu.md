# Windows Titlebar Menu

## Goal

Enable a custom-drawn top menu on Windows desktop, putting the usual `File / View / Help` actions into the workspace top bar while keeping the system window control buttons.

## Implementation

- The main window on Windows switches to `titleBarStyle: "hidden" + titleBarOverlay`, keeping `backgroundMaterial: "acrylic"`.
- The main process adds a unified `executeDesktopCommand` command entry; the native app menu and the renderer top menu share the same action implementations.
- The UI conditionally renders `WindowsCaptionMenuButton` in `WorkspaceHeader` for Windows/Linux desktop, calling main-process commands through `IPlatformService.executeDesktopCommand()`.
- The new-task draft state does not render the full `WorkspaceHeader`, but Windows/Linux desktop still needs the top-right Terminal toggle button and merged menu button. The UI renders the shared Terminal entry and `WindowsCaptionMenuButton` in order in the shell's outer titlebar area, restoring only desktop window-level entries, not the workspace path, branch, or task-related header content. The Windows draft-state merged menu button keeps the same size, square corners, and hover style as the session task header entry, but drops the left border, and the outer layer draws no extra `bg-background-win-alt` or `border-b border-border`, avoiding an isolated color block in the transparent title area.
- The Linux new-task draft state's merged menu keeps the Linux titlebar surface style on its outer layer, with `rounded-bl-xl` on the bottom-left corner, forming one level with the custom-drawn window button area on the right.
- The new-task draft state does not render the full `WorkspaceHeader` on desktop, but renders a light `<header class="h-10 [app-region:drag]">` at the same layout position as the titlebar drag area. That header participates in the main content's vertical layout, avoiding an absolute overlay over ChatView, while staying below the top-right window menu's click layer.
- The check-for-updates menu item subscribes to `IPlatformService.onUpdateStateChanged()` and actively pulls the current state via `IPlatformService.getUpdateState()` when the menu opens. The main process's `electron-updater` state keeps syncing to the renderer through `PlatformChannels.UpdateStateChanged`, so the Windows custom menu can show checking, download progress, and restart-to-install states just like the macOS native menu.

## Current menu items

- Merged menu: New task, Open Workspace, Open in File Explorer, About Spark, Check for Updates (shows status and percentage while checking/downloading), Feedback, Community (when an entry is available), Export Logs, Toggle Developer Tools (dev), Resource Manager (dev), Close Window

## Windows workspace outer edge

### Product semantics

The system window shape is decided by Windows/DWM, and the renderer only owns the workspace content panel. The two cannot be merged under
`isWindowsDesktop` alone, or Windows 10 and Windows 11, normal and maximized windows, would pollute each other.

| System and window state | System window shape | Workspace content panel |
| --- | --- | --- |
| Windows 11 normal window | DWM native rounded corners | keep rounded corners and the full weak border |
| Windows 11 maximized | DWM edge is square | the content panel switches to square corners in sync; the top, right, and bottom borders touching the window edge are removed, keeping only the left separator |
| Windows 10 normal/maximized | system native square corners | only the two right corners touching the system edge go square; the existing full weak border and inner left rounding stay |
| Windows capability unknown / IPC failure | not yet confirmed | keep the pre-change rounding and full weak border, never misjudging the unknown state as Windows 10 |
| macOS, Linux, Web, phone Web | outside this feature | keep the existing styles and responsive coverage |

Windows build `>= 22000` is the Windows 11 native rounded-corner capability boundary. The build and maximized state are read by
the Electron main process and injected into the UI through preload and `IPlatformService`; the UI never reads Node or
`window.zcode`。

When Windows 11 is maximized, the renderer workspace content panel and the DWM outline uniformly use square corners. This feature never changes
the system window shape through pseudo-maximization, window shapes, or work area bounds modification.

### State chain

```text
Windows build ───────────────┐
                             v
BrowserWindow maximize/unmaximize -> main computes the window appearance state
                                      |
                                      v
                         preload IPC query + state events
                                      |
                                      v
                           IPlatformService（desktop）
                                      |
                                      v
                           useAppChromeState（UI）
                                      |
                                      v
                     WorkspaceShellLayout style matrix

Web / phone Web -> IPlatformService fallback -> never enters the Windows style branch
```

### Impact surface and invariants

- Direct impact: desktop main window state, desktop preload, the shared platform interface, and the workspace shell's outer-edge styles.
- Must check: the four combinations of Windows 10/11 × normal/maximized, plus the initialization path of a window first loaded maximized.
- Not affected: titlebar button commands, Agent/session, the desktop continuous message flow, and the phone remote replayable recovery chain.
- No new persistence: the maximized state is held live by `BrowserWindow`, and the renderer subscribes to changes after its first query.
- Windows Snap layouts and system fullscreen are not equal to `BrowserWindow.isMaximized()`; this round keeps the normal window styles,
  without claiming to change these states' DWM outline.

### Acceptance cases

1. A Windows 11 normal window still shows native rounded corners, and the content panel keeps its current rounding and weak border.
2. When Windows 11 is maximized, all four content panel corners are square, and no extra top, right, or bottom stroke appears at the window edge.
3. When Windows 11 switches between maximized and restored, the styles follow immediately without a refresh.
4. Windows 10 normal and maximized both avoid simulating right-side outer rounding while keeping the original top, right, and bottom weak borders.
5. When the window capability query fails or the bridge is unavailable, keep the pre-change styles without flashing into the Windows 10 style.
6. The existing layouts and responsive styles of macOS, Linux, Web, and phone Web are unchanged.
