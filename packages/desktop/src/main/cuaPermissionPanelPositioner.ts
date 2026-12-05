/**
 * Geometry for the permission drag floating window.
 *
 * Deliberately pure functions with no Electron dependency: snapping needs the external data "System Settings window bounds", which may be
 * unavailable at any time (the CLI providing it not shipped, killed, or the settings page simply not open). Separating geometry from data acquisition makes the fail-open
 * behavior exhaustively testable - snapping is a visual enhancement, not a usability prerequisite, and without bounds it must fall back to a position that definitely works.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanelSize {
  width: number;
  height: number;
}

export interface ResolvePanelBoundsInput {
  /** Screen coordinates of the System Settings main window; null means currently unavailable (fail-open to the screen bottom). */
  settings: Rect | null;
  /** The target display's usable work area (menu bar/Dock excluded). */
  display: Rect;
  panel: PanelSize;
}

/** The slight overlap with the settings page's bottom edge when snapped, visually joining the panel and the settings page. */
const ANCHOR_OVERLAP_PX = 6;
/** The margin from the screen bottom in fail-open. */
const SCREEN_BOTTOM_INSET_PX = 28;

function clamp(value: number, min: number, max: number): number {
  // When max < min (the panel is bigger than the visible area), staying inside the top/left boundary takes priority.
  return Math.max(min, Math.min(value, max));
}

function isUsableRect(rect: Rect | null): rect is Rect {
  // CGWindowList occasionally returns a 0-size transitional window; snapping to it would throw the panel to a screen corner, so treat it as unusable.
  return rect !== null && rect.width > 0 && rect.height > 0;
}

export function resolvePanelBounds(input: ResolvePanelBoundsInput): Rect {
  const { settings, display, panel } = input;

  const anchored = isUsableRect(settings);
  const rawX = anchored
    ? settings.x + (settings.width - panel.width) / 2
    : display.x + (display.width - panel.width) / 2;
  const rawY = anchored
    ? settings.y + settings.height - ANCHOR_OVERLAP_PX
    : display.y + display.height - panel.height - SCREEN_BOTTOM_INSET_PX;

  return {
    x: Math.round(clamp(rawX, display.x, display.x + display.width - panel.width)),
    y: Math.round(clamp(rawY, display.y, display.y + display.height - panel.height)),
    width: Math.round(panel.width),
    height: Math.round(panel.height),
  };
}
