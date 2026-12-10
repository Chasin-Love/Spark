// The worktree-related SessionPane → row component channel (docs/git/worktree.md §3.6).
// Context is used instead of passing props down layer by layer: the fork destination exists only in the desktop main workspace, and mobile and the old shell default to unavailable.
import { createContext, useContext } from "react";
import type { ConversationRowTarget } from "@spark/shared/forge-protocol-v4";

/**
 * Fork destination. When forkToWorktree is null only the one-click behavior of "fork in the current directory" is kept;
 * available=false means the entry is visible but the Agent does not support it, shown as disabled;
 * inWorktree means the parent task runs in a managed worktree, and the first item's copy is "fork in the current worktree".
 * value must be memoized by the provider, to keep the stable-reference optimization of row components.
 */
export interface ForkDestinationValue {
  forkToWorktree: ((target: ConversationRowTarget) => void) | null;
  available: boolean;
  inWorktree: boolean;
}

export const ForkDestinationContext = createContext<ForkDestinationValue>({
  forkToWorktree: null,
  available: false,
  inWorktree: false,
});

export function useForkDestination(): ForkDestinationValue {
  return useContext(ForkDestinationContext);
}
