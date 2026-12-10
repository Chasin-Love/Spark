import { create } from "zustand";
import type { ModelSelection } from "@spark/shared";
import type { SubmissionMode } from "@spark/shared/forge-protocol-v4";

/**
 * One-shot handoff from Settings > Recipes "Start" to the chat draft's SessionPane.
 * Start writes the pending launch, leaves Settings and creates a new draft; the pane that sees a
 * NEW draft (draftFocusVersion moved past draftFocusVersionAtRequest) consumes it and sends the
 * prompt through the normal composer path. Renderer-memory only, never persisted.
 */
export interface PendingRecipeLaunch {
  workspacePath: string;
  workspaceIdentity?: string;
  prompt: string;
  modelSelection?: ModelSelection;
  mode?: SubmissionMode;
  /** The draft generation seen when Start was clicked; only a later draft consumes the launch. */
  draftFocusVersionAtRequest: number;
  /** Start time; a launch older than a minute is stale and cleared instead of sent. */
  requestedAt: number;
}

interface RecipeLaunchState {
  pendingLaunch: PendingRecipeLaunch | null;
  requestRecipeLaunch: (launch: PendingRecipeLaunch) => void;
  clearRecipeLaunch: () => void;
}

export const useRecipeLaunchStore = create<RecipeLaunchState>((set) => ({
  pendingLaunch: null,
  requestRecipeLaunch: (launch) => set({ pendingLaunch: launch }),
  clearRecipeLaunch: () => set({ pendingLaunch: null }),
}));
