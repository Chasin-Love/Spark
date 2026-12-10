import { create } from "zustand";

/**
 * v126: after a "Restore files and chat" the first undone user message is re-shown above the input
 * box with run / edit / skip (Gemini /restore style). The panel that applied the restore writes the
 * prompt here from the apply ack; the SessionPane card consumes it. Renderer-memory only: a reload
 * simply loses the card, the restore itself is already persisted.
 */
interface UndoneActionState {
  undonePrompt: string | null;
  setUndonePrompt: (prompt: string) => void;
  clearUndonePrompt: () => void;
}

export const useUndoneActionStore = create<UndoneActionState>((set) => ({
  undonePrompt: null,
  setUndonePrompt: (prompt) => set({ undonePrompt: prompt }),
  clearUndonePrompt: () => set({ undonePrompt: null }),
}));
