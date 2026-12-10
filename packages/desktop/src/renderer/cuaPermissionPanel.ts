import type {
  CuaPermissionKind,
  Locale,
  PrepareCuaHelperPermissionDragResult,
} from "@spark/shared";
import { resolveCuaPermissionPanelMessages } from "./cuaPermissionPanelMessages.js";

interface CuaPermissionPanelState {
  permission: CuaPermissionKind;
  locale: Locale;
  iconDataUrl: string | null;
}

declare global {
  interface Window {
    cuaPermissionPanel?: {
      prepareDrag?(): Promise<PrepareCuaHelperPermissionDragResult>;
      startDrag?(): void;
      notifyDragEnded?(): void;
      onState?(callback: (state: CuaPermissionPanelState) => void): () => void;
    };
  }
}

const bridge = window.cuaPermissionPanel;
const tile = document.getElementById("tile");
const hintPrefix = document.getElementById("hintPrefix");
const permissionLabel = document.getElementById("permissionLabel");
const hintSuffix = document.getElementById("hintSuffix");
const completion = document.getElementById("completion");
const icon = document.querySelector<HTMLElement>(".icon");

// Warm up at mount: install+verify is async and must finish before the user starts dragging,
// or dragstart cannot start the drag synchronously (waiting on I/O misses the gesture window).
// Along the way, get the Helper's real display name - the tile must show it, not a hardcoded string,
// because the row in the macOS permission list is named exactly this value (with a Dev suffix in dev),
// and only when both sides match can the user confirm "what I drag in is it".
bridge
  ?.prepareDrag?.()
  .then((result) => {
    const appName = document.getElementById("appName");
    if (result?.helperDisplayName && appName) {
      appName.textContent = result.helperDisplayName;
    }
  })
  .catch(() => {});

bridge?.onState?.((state) => {
  const messages = resolveCuaPermissionPanelMessages(state.locale, state.permission);
  document.documentElement.lang = state.locale;
  document.title = messages.documentTitle;
  if (tile) tile.title = messages.dragTitle;
  if (hintPrefix) hintPrefix.textContent = messages.hintPrefix;
  if (permissionLabel) permissionLabel.textContent = messages.permissionLabel;
  if (hintSuffix) hintSuffix.textContent = messages.hintSuffix;
  if (completion) completion.textContent = messages.completion;
  // Replace the placeholder gradient with the real Spark icon, consistent with the icon of that row in the system settings list.
  if (state.iconDataUrl && icon) {
    icon.style.backgroundImage = `url("${state.iconDataUrl}")`;
  }
});

let dragStarted = false;

tile?.addEventListener("dragstart", (event) => {
  // The HTML5 default drag must be prevented, with main starting the native file drag via webContents.startDrag instead -
  // only a native drag session can be accepted by the system settings permission list.
  event.preventDefault();
  dragStarted = true;
  bridge?.startDrag?.();
});

// Authorization completes once the drag finishes, and the overlay should yield. Use drag end, not closing the window inside dragstart: startDrag only
// hands the drag session to the OS (non-blocking), and the drag source vanishing immediately can interrupt the ongoing drag.
const notifyDragEnded = () => {
  if (!dragStarted) return; // A click without a drag should not close the window.
  dragStarted = false;
  bridge?.notifyDragEnded?.();
};

// Whether dragend still fires after preventDefault depends on the Electron implementation, so mouseup backs it up
// (mouse events return to the page after the native drag session ends). Both signals are gated by dragStarted, and main-side
// hide is idempotent, so duplicate notifications are harmless. With neither signal, freezePosition still backs up: the overlay does not drift.
tile?.addEventListener("dragend", notifyDragEnded);
document.addEventListener("mouseup", notifyDragEnded);
