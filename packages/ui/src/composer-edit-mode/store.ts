// The edit mode's renderer in-memory state: belongs only to the originating renderer, and does not enter the snapshot, relay, or main process;
// it disappears naturally on refresh.
import { create } from "zustand";
import { COMPOSER_EDIT_SCOPE_MARKER, type ComposerEditSession } from "./contract.js";

let nextEditScopeNonce = 1;

/**
 * Use a new edit scope every time edit mode is entered: when the edit target switches the scope must change, so the draft owner loads the new prefill
 * rather than reusing the previous target's edit content.
 */
export function createComposerEditScopeId(sessionId: string): string {
  return `${sessionId}${COMPOSER_EDIT_SCOPE_MARKER}${nextEditScopeNonce++}`;
}

interface ComposerEditStoreState {
  sessions: Record<string, ComposerEditSession>;
  begin: (key: string, session: Omit<ComposerEditSession, "focusRequest">) => void;
  update: (key: string, patch: Partial<ComposerEditSession>) => void;
  end: (key: string) => void;
  requestFocus: (key: string) => void;
}

export const useComposerEditStore = create<ComposerEditStoreState>((set) => ({
  sessions: {},
  begin: (key, session) =>
    set((state) => ({
      sessions: {
        ...state.sessions,
        [key]: { ...session, focusRequest: (state.sessions[key]?.focusRequest ?? 0) + 1 },
      },
    })),
  update: (key, patch) =>
    set((state) => {
      const current = state.sessions[key];
      if (!current) return state;
      return { sessions: { ...state.sessions, [key]: { ...current, ...patch } } };
    }),
  end: (key) =>
    set((state) => {
      if (!state.sessions[key]) return state;
      const { [key]: _ended, ...sessions } = state.sessions;
      return { sessions };
    }),
  requestFocus: (key) =>
    set((state) => {
      const current = state.sessions[key];
      if (!current) return state;
      return {
        sessions: {
          ...state.sessions,
          [key]: { ...current, focusRequest: current.focusRequest + 1 },
        },
      };
    }),
}));

export function getComposerEditSession(key: string): ComposerEditSession | undefined {
  return useComposerEditStore.getState().sessions[key];
}
