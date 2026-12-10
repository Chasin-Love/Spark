/** The type of the existing layout entry point; model, permission, and session state do not belong to this contract. */
export interface ComposerToolbarLayoutContract {
  fit: typeof import("@/prompt-editor/useComposerToolbarFit.js").fitComposerToolbar;
}

export type UseComposerToolbarFit =
  typeof import("@/prompt-editor/useComposerToolbarFit.js").useComposerToolbarFit;
