// The side-pane-full-view module contract (spec: docs/ui/side-pane-full-view.md).
// Types only; the runtime implementation is exposed via index.ts.

export type SidePaneFullViewSurface = "conversation" | "side-pane";
export type SidePaneFullViewFloating = "collapsed" | "expanded" | "minimized";

export interface SidePaneFullViewState {
  readonly surface: SidePaneFullViewSurface;
  readonly floating: SidePaneFullViewFloating;
}

export interface SidePaneFullViewController {
  /** The effective full view; null when the panel is closed, the platform does not support it, or the current owner has no record. */
  readonly fullView: SidePaneFullViewState | null;
  enter(): void;
  exit(): void;
  toggle(): void;
  setSurface(surface: SidePaneFullViewSurface): void;
  setFloating(floating: SidePaneFullViewFloating): void;
}

export type FloatingAnchor =
  | "top-left"
  | "top-right"
  | "left-center"
  | "right-center"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export type SidePaneFullViewHostMode = "normal" | "conversation" | "floating";

export type ConversationPanePresentation = "docked" | "floating";

export interface FloatingAnswer {
  readonly rowId: number;
  readonly text: string;
}

export interface ConversationPaneFloatingStatus {
  readonly running: boolean;
  readonly blockingInteractionId: string | null;
  /** The current conversation owner (formal task taskId, draft `__draft__`); the answer bubble is recorded separately by it. */
  readonly ownerKey: string;
  /**
   * The run state and final answer of the last turn of the timeline, both taken from the same render unit;
   * null when there is no timeline report yet.
   */
  readonly latestTurn: {
    readonly turnKey: string | null;
    readonly running: boolean;
    readonly answer: FloatingAnswer | null;
  } | null;
}

/**
 * The answer bubble of each owner. seenTurnKey is the last turn already counted as "seen":
 * undefined means no baseline has been established yet (the owner is seen for the first time, or just returned to the floating form); null means a turn was running at baseline time,
 * with no finished turn seen yet. After that, a turn with a different turnKey that is finished and has a final answer pops up.
 * It does not depend on observing "running": a turn that ends quickly may go from never started to finished within a single render.
 */
export interface FloatingAnswerBubbleState {
  readonly seenTurnKey: string | null | undefined;
  readonly answer: FloatingAnswer | null;
}

export interface ConversationPanePresentationValue {
  readonly presentation: ConversationPanePresentation;
  /** The focus pane reports run state and blocking interactions, for the floating window action bar and the minimize button to display. */
  readonly reportFloatingStatus: (status: ConversationPaneFloatingStatus) => void;
  /** The focus pane reports the measured height of the bottom input area, by which the floating window collapsed state crops. */
  readonly reportComposerDockHeight: (heightPx: number) => void;
}
