// Item 28: per-pane split controls (swap by drag, expand / unsplit). Own design, inspired by the idea of a small
// handle on each split pane. Provided by the workspace chat area only while a split group is active.
import { createContext, useContext } from "react";

export const PANE_DRAG_MIME = "application/x-spark-pane-id";

export interface PaneSplitControls {
  /** Swap the chats shown in two panes. */
  readonly swapPanes: (fromPaneId: string, toPaneId: string) => void;
  /** Break the split and show this pane's chat full size (the group stays in the sidebar and can be reopened). */
  readonly expandPane: (paneId: string) => void;
}

export const PaneSplitControlsContext = createContext<PaneSplitControls | null>(null);

export function usePaneSplitControls(): PaneSplitControls | null {
  return useContext(PaneSplitControlsContext);
}

/**
 * v116 item 31 (Zen-style split): dropping a chat dragged from the sidebar onto a pane splits that pane and shows the chat beside it.
 * Provided always (also with no split yet), unlike PaneSplitControls which only exists while a split group is active.
 */
export interface PaneSessionDrop {
  readonly dropSession: (
    paneId: string,
    side: "left" | "right",
    payload: {
      readonly workspacePath: string;
      readonly workspaceIdentity?: string;
      readonly remoteSessionId?: string;
      readonly sessionId: string;
    },
  ) => void;
}

export const PaneSessionDropContext = createContext<PaneSessionDrop | null>(null);

export function usePaneSessionDrop(): PaneSessionDrop | null {
  return useContext(PaneSessionDropContext);
}

/** Left half of the pane = split to the left, right half = split to the right. */
export function sessionDropSide(clientX: number, rect: { left: number; width: number }): "left" | "right" {
  return clientX < rect.left + rect.width / 2 ? "left" : "right";
}
