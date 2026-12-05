# Windows Caption Menu Button

- Only on Windows desktop, a custom-drawn menu button renders to the left of the native minimize/maximize/close buttons.
- This button does not replace the native caption buttons; it only adds an app-level quick entry.
- The horizontal boundary between the custom button and the native caption buttons uses the Window Controls Overlay's
  `titlebar-area-x` / `titlebar-area-width` CSS environment variables as the source of truth; window width minus the available
  titlebar area is the right native control zone safety margin. `136px / zoomFactor` is only a compatibility fallback for old Electron,
  test environments or missing environment variables; it must not override the real system/DPI geometry.
- The Windows custom Terminal, sidebar and dropdown menu button widths derive from the right native control zone's total width divided by three,
  so they keep the same column width as the native minimize, maximize and close buttons after page zoom;
  a fixed `46px` must not be the final visual width after zoom.
- The workspace task header, new-task draft title bar and Settings title bar must reuse the same safety-zone calculation;
  at default zoom, the minimum `-3` level, the maximum `+5` level and across Windows DPIs, the dropdown button's hit area
  must never enter the native minimize button area.
- Menu items prefer reusing existing platform commands and workspace actions, avoiding a parallel logic set.
- Menu order is grouped as workspace actions, help actions, dev diagnostic actions, window actions; the help group inserts an extra separator between "检查更新" ("Check for updates") and "问题反馈" ("Report issue"), separating system updates from user support.
- Help and diagnostic entries uniformly reuse `DesktopCommandIds`, avoiding capability drift between the Windows caption menu and the desktop main menu.
