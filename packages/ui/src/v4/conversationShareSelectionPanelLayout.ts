/** The geometric constraints of the share selection panel; the panel content itself still adapts through CSS. */
export const CONVERSATION_SHARE_SELECTION_PANEL_EDGE_INSET_PX = 24;
export const CONVERSATION_SHARE_SELECTION_PANEL_DOCK_GAP_PX = 16;
/** Two candidate rows (48px each, 8px gap) plus the panel's top and bottom padding of 16px; below this height the panel is no longer usable. */
export const CONVERSATION_SHARE_SELECTION_PANEL_MIN_HEIGHT_PX = 120;
export const CONVERSATION_SHARE_SELECTION_PANEL_MAX_HEIGHT_PROPERTY =
  "--conversation-share-selection-panel-max-height";
export const CONVERSATION_SHARE_SELECTION_PANEL_CENTER_Y_PROPERTY =
  "--conversation-share-selection-panel-center-y";

export interface ConversationShareSelectionPanelLayoutInput {
  /** The height of the conversation content container, excluding WorkspaceHeader. */
  containerHeightPx: number;
  /** The top of the bottom composer/share dock, in coordinates relative to the conversation content container. */
  dockStartPx: number;
}

export interface ConversationShareSelectionPanelLayout {
  centerYPx: number;
  maxHeightPx: number;
  topPx: number;
  bottomPx: number;
}

function normalizeSize(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Compute the panel's maximum visible height and vertical anchor.
 *
 * When the panel has little content the actual height is decided by content measurement; here only max-height is provided, to avoid
 * the natural height exceeding the bottom dock and covering the input area. The top baseline is fixed inside the margin safe zone,
 * and on a bottom collision only the panel's visible height is compressed, and the list is still scrolled by ScrollArea.
 *
 * One cannot just do `min(container available height, height above the dock)`; in a short viewport or with a tall dock
 * the latter tends to 0, and the panel is squashed into an unusable zero-height sliver. Now a minimum height is kept:
 * first reclaim the top safe distance, and only when still not enough may it intrude into the dock gap, and it never exceeds the container itself.
 */
export function resolveConversationShareSelectionPanelLayout({
  containerHeightPx,
  dockStartPx,
}: ConversationShareSelectionPanelLayoutInput): ConversationShareSelectionPanelLayout {
  const containerHeight = normalizeSize(containerHeightPx);
  const dockStart = Math.min(containerHeight, normalizeSize(dockStartPx));
  const unconstrainedMaxHeight = Math.max(
    0,
    containerHeight - CONVERSATION_SHARE_SELECTION_PANEL_EDGE_INSET_PX * 2,
  );
  const minHeight = Math.min(
    unconstrainedMaxHeight,
    CONVERSATION_SHARE_SELECTION_PANEL_MIN_HEIGHT_PX,
  );
  const top = Math.max(
    0,
    Math.min(
      CONVERSATION_SHARE_SELECTION_PANEL_EDGE_INSET_PX,
      dockStart - CONVERSATION_SHARE_SELECTION_PANEL_DOCK_GAP_PX - minHeight,
    ),
  );
  const availableHeight = Math.max(
    0,
    dockStart - CONVERSATION_SHARE_SELECTION_PANEL_DOCK_GAP_PX - top,
  );
  const maxHeight = Math.max(minHeight, Math.min(unconstrainedMaxHeight, availableHeight));

  return {
    centerYPx: top + maxHeight / 2,
    maxHeightPx: maxHeight,
    topPx: top,
    bottomPx: top + maxHeight,
  };
}

/** Write the layout result into the shared parent container, so the panel and the Timeline use the same coordinate system. */
export function syncConversationShareSelectionPanelLayout(
  container: HTMLElement,
  dock: HTMLElement,
): ConversationShareSelectionPanelLayout {
  const containerRect = container.getBoundingClientRect();
  const dockRect = dock.getBoundingClientRect();
  const layout = resolveConversationShareSelectionPanelLayout({
    containerHeightPx: containerRect.height,
    dockStartPx: dockRect.top - containerRect.top,
  });
  const maxHeight = `${layout.maxHeightPx}px`;
  const centerY = `${layout.centerYPx}px`;

  if (
    container.style.getPropertyValue(CONVERSATION_SHARE_SELECTION_PANEL_MAX_HEIGHT_PROPERTY) !==
    maxHeight
  ) {
    container.style.setProperty(CONVERSATION_SHARE_SELECTION_PANEL_MAX_HEIGHT_PROPERTY, maxHeight);
  }
  if (
    container.style.getPropertyValue(CONVERSATION_SHARE_SELECTION_PANEL_CENTER_Y_PROPERTY) !==
    centerY
  ) {
    container.style.setProperty(CONVERSATION_SHARE_SELECTION_PANEL_CENTER_Y_PROPERTY, centerY);
  }

  return layout;
}
