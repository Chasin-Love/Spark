import type { ReactNode } from "react";
import type { ConversationSharePreflightResult } from "@spark/services";
export type {
  ConversationSharePreflightResult,
  ConversationShareTurnPreflightResult,
  ConversationShareFailureIssue,
} from "@spark/services";

/** UI state is for display only; the sole owner of preflight results and cache is SessionPane. */
export type ConversationSharePreflightState =
  | { status: "idle" | "checking" }
  | ({ status: "ready" | "stale" } & ConversationSharePreflightResult);

export interface ConversationSharePreflightStatusProps {
  /**
   * Deselect a whole turn. Accepts only productTurnId: turnOrdinal is a display ordinal the service numbers across all turnHeaders,
   * and using it to look up the UI's per-query list would deselect a different turn.
   */
  onDeselectTurn?: (productTurnId: string) => void;
  /** Transport-class blocks (network/RPC jitter) have no actionable object, and can only be re-preflighted as a whole. */
  onRetryPreflight?: () => void;
  preflight?: ConversationSharePreflightState;
}

/** User close/cancel is executed by the external owner; during publishing the popover does not accept closing. */
export interface ConversationSharePopoverProps {
  sessionId: string;
  open: boolean;
  publishing: boolean;
  selecting: boolean;
  onClose: () => void;
  onCancelSelection: () => void;
  children: ReactNode;
}

/** One request generation. After cancellation, no callback, including the results of already issued async work, may commit state. */
export interface ConversationSharePreflightRequest<T> {
  request: () => Promise<T>;
  onResolved: (result: T) => void;
  onRejected: (error: unknown) => void;
  onError: (error: unknown) => void;
}
