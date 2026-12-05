// The zustand assembly of the split-screen Layout/Focus layers.
// The model and pure state machine are in paneLayoutTree.ts and persistence in paneLayoutPersistence.ts -
// this file only does store assembly + the persistence subscription, and re-exports both (a single entry for consumers).
import { create } from "zustand";
import { isRendererReloadNavigation } from "@/lib/rendererNavigation.js";
import {
  persistPaneLayout,
  readPersistedPaneLayout,
} from "@/v4/paneLayoutPersistence.js";
import {
  bindPaneSession,
  closePane,
  confirmRestoredPaneSession,
  focusPane,
  INITIAL_PANE_LAYOUT,
  openSessionInNewPane,
  replacePaneBinding,
  setSplitNodeRatio,
  splitPaneAt,
  splitPaneAtSide,
  type PaneBinding,
  type PaneLayoutSnapshot,
  type PaneSplitSide,
  type PaneWorkspaceScope,
  type SplitDirection,
} from "@/v4/paneLayoutTree.js";

const persistedPaneLayoutAtModuleLoad = readPersistedPaneLayout();
const restoredPaneLayoutAtModuleLoad = isRendererReloadNavigation()
  ? persistedPaneLayoutAtModuleLoad
  : null;

/** For the cold-start entry: identify and clean up a layout left by the previous renderer that should not be restored this time. */
export function hadPersistedPaneLayoutAtModuleLoad(): boolean {
  return persistedPaneLayoutAtModuleLoad !== null;
}

export * from "@/v4/paneLayoutTree.js";
export * from "@/v4/paneLayoutPersistence.js";

export interface PaneLayoutStore extends PaneLayoutSnapshot {
  /** Split a draft pane off at the anchor pane (bound to a scope, bound in place after the first send's createSession). */
  splitPane: (
    anchorPaneId: string,
    direction: SplitDirection,
    scope: PaneWorkspaceScope,
  ) => void;
  /** Split off panes already bound to a session around the anchor pane (draft drop / non-group drag entry). */
  splitPaneWithBinding: (
    anchorPaneId: string,
    side: PaneSplitSide,
    binding: PaneBinding,
  ) => void;
  /** Sidebar/drill-down entry: if already open -> focus; otherwise split the focused pane to the right and bind the session. */
  openSessionInNewPane: (scope: PaneWorkspaceScope, sessionId: string) => void;
  /** Draft temporary layout: an ordinary sidebar click only replaces the focused secondary, and does not overwrite the primary draft. */
  replacePaneBinding: (paneId: string, binding: PaneBinding) => void;
  closePane: (paneId: string) => void;
  focusPane: (paneId: string) => void;
  bindPaneSession: (paneId: string, sessionId: string) => void;
  setSplitRatio: (splitId: string, ratio: number) => void;
  confirmRestoredPaneSession: (paneId: string) => void;
  /** When creating a new task/draft, exit the split display and return to the single primary panel. */
  resetToPrimaryPane: () => void;
}

/** One per window; action references are stable and can be passed straight down to memo components. */
export const usePaneLayoutStore = create<PaneLayoutStore>()((set) => ({
  // Only a renderer reload in the same window restores the layout from localStorage; an app cold start begins from a single primary draft.
  ...(restoredPaneLayoutAtModuleLoad ?? INITIAL_PANE_LAYOUT),

  splitPane: (anchorPaneId, direction, scope) => {
    set((state) =>
      splitPaneAt(state, anchorPaneId, direction, {
        workspaceScope: scope,
        sessionId: null,
      }),
    );
  },

  splitPaneWithBinding: (anchorPaneId, side, binding) => {
    set((state) => splitPaneAtSide(state, anchorPaneId, side, binding));
  },

  openSessionInNewPane: (scope, sessionId) => {
    set((state) => openSessionInNewPane(state, scope, sessionId));
  },

  replacePaneBinding: (paneId, binding) => {
    set((state) => replacePaneBinding(state, paneId, binding));
  },

  closePane: (paneId) => {
    set((state) => closePane(state, paneId));
  },

  focusPane: (paneId) => {
    set((state) => focusPane(state, paneId));
  },

  bindPaneSession: (paneId, sessionId) => {
    set((state) => bindPaneSession(state, paneId, sessionId));
  },

  setSplitRatio: (splitId, ratio) => {
    set((state) => setSplitNodeRatio(state, splitId, ratio));
  },

  confirmRestoredPaneSession: (paneId) => {
    set((state) => confirmRestoredPaneSession(state, paneId));
  },

  resetToPrimaryPane: () => {
    set(INITIAL_PANE_LAYOUT);
  },
}));

// Persist on layout change (when a transition function is a no-op keeping the original reference zustand does not notify, so there are no redundant writes).
usePaneLayoutStore.subscribe((state) => {
  persistPaneLayout(state);
});
