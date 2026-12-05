import type { ReactElement } from "react";
import type { SparkTaskMeta } from "@spark/shared";

/**
 * The input contract of the session row hover card.
 *
 * The card is read-only and does not modify task, workspace or Git state; the caller provides the task facts and the in-row display name,
 * and the card itself queries a one-time Git snapshot by the task cwd.
 */
export interface TaskRowIdentityHoverCardProps {
  /** The task facts corresponding to the session row; the worktree label, path and recent activity are all derived from it. */
  task: SparkTaskMeta;
  /** The workspace name currently shown by the session row; a worktree task is overridden in the card by `<repo name> · <bucket>`. */
  workspaceLabel: string;
  /** The Host session of a remote session; used to route home abbreviation and Git queries to the remote. */
  remoteSessionId?: string;
  /**
   * Explicitly disabled when the current surface should not show a hover card (for example a grouped row in Web remote).
   * Remote not connected is not a disable condition: the card still shows the known path and activity time, and only skips the RPC.
   */
  disabled?: boolean;
  /** The trigger must be a single element, and Radix HoverCardTrigger merges onto that element. */
  children: ReactElement;
}
