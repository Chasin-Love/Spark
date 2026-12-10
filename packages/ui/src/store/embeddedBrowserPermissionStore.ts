import { create } from "zustand";
import type { EmbeddedBrowserPermissionPromptEvent } from "@spark/shared";

/**
 * Built-in browser permission dialog queue: main pushes requests via IPC, and after the user acts the component sends the decision back and dequeues.
 * Main has already done same origin+permission dedup and a 10s timeout; here only render-time queuing is handled.
 */
interface EmbeddedBrowserPermissionState {
  prompts: EmbeddedBrowserPermissionPromptEvent[];
  receivePrompt: (event: EmbeddedBrowserPermissionPromptEvent) => void;
  /** After main settles the same requestId by timeout, the renderer side dequeues synchronously (the next push is unaffected). */
  dropPrompt: (requestId: string) => void;
}

export const useEmbeddedBrowserPermissionStore = create<EmbeddedBrowserPermissionState>((set) => ({
  prompts: [],
  // A push with the same requestId is a hot update of the list (Bluetooth scan/USB enumeration firing continuously), so replace rather than append.
  receivePrompt: (event) =>
    set((state) => ({
      prompts: state.prompts.some((prompt) => prompt.requestId === event.requestId)
        ? state.prompts.map((prompt) => (prompt.requestId === event.requestId ? event : prompt))
        : [...state.prompts, event],
    })),
  dropPrompt: (requestId) =>
    set((state) => ({ prompts: state.prompts.filter((prompt) => prompt.requestId !== requestId) })),
}));
