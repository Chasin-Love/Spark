import type { SessionLifecycleSnapshot, SparkWorkspaceRef } from "@spark/shared";
export type {
  SessionLifecycleState,
  SessionLifecycleOperation,
  SessionLifecycleFailure,
  SessionLifecycleSnapshot,
} from "@spark/shared";

/** Manages only run instances in the current process; creates/deletes no persistent session, and does not replace the stop-generation interface. */
export interface SessionLifecycle {
  /** Read-only; a missing or deleted session errors, never implicitly started. */
  getState(sessionId: string): Promise<SessionLifecycleSnapshot>;
  /** Idempotently restore an existing session; the instance is ready on completion, no long-term keep-alive lease offered. */
  ensureReady(sessionId: string, workspace?: SparkWorkspaceRef): Promise<void>;
  /** Idempotent release; a pre-check refusal has no side effects, and the instance is unloaded on completion. */
  stop(sessionId: string): Promise<void>;
  /** Atomically own the whole stop -> ensureReady; ready on completion. */
  restart(sessionId: string, workspace?: SparkWorkspaceRef): Promise<void>;
}

/** Lifecycle side effects are host-injected; the stop pre-check is synchronous, the activation pre-check may read asynchronously but must not modify attribution. */
export interface SessionLifecycleHost {
  exists(sessionId: string): Promise<boolean>;
  hasRuntime(sessionId: string): boolean;
  validateActivation(sessionId: string, workspace?: SparkWorkspaceRef): Promise<void>;
  activate(sessionId: string, workspace?: SparkWorkspaceRef): Promise<void>;
  assertCanStop(sessionId: string): void;
  release(sessionId: string, initializationFailed?: boolean): Promise<void>;
  onOperationSettled?(sessionId: string): void;
  onChange?(snapshot: SessionLifecycleSnapshot): void;
}

export class SessionLifecycleError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SessionLifecycleError";
  }
}
