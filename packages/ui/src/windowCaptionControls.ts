import type { CSSProperties } from "react";

export const WINDOWS_CAPTION_CONTROLS_DEFAULT_RIGHT_INSET_PX = 136;
export const WINDOWS_CAPTION_CONTROLS_RIGHT_INSET_VAR =
  "var(--windows-caption-controls-right-inset)";
export const WINDOWS_CAPTION_CONTROL_WIDTH_VAR = "var(--windows-caption-control-width)";

type WindowsCaptionControlsStyle = CSSProperties & {
  "--windows-caption-controls-right-inset": string;
  "--windows-caption-control-width": string;
};

export function createWindowsCaptionControlsStyle(
  _fallbackRightInsetPx = WINDOWS_CAPTION_CONTROLS_DEFAULT_RIGHT_INSET_PX,
): WindowsCaptionControlsStyle {
  return {
    // The self-drawn buttons scale with the page; after WCO is closed the geometry may still return the whole window width, and it can no longer be used to compute the safe area.
    "--windows-caption-controls-right-inset": `${WINDOWS_CAPTION_CONTROLS_DEFAULT_RIGHT_INSET_PX}px`,
    // The old caption menu of the settings page still reuses a three-way split width; the compact window controls themselves use a fixed 28px.
    "--windows-caption-control-width":
      "calc(var(--windows-caption-controls-right-inset) / 3)",
  };
}

// This style may be enabled explicitly only by the Windows title bar path, to avoid affecting the original spacing of the Linux self-drawn title bar.
export const WINDOWS_CAPTION_CONTROL_CLASS =
  "h-full w-[var(--windows-caption-control-width,46px)] rounded-none";
