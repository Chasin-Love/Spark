// Cold-recovery coordinator: when a subscription lands on a session that is not in the in-memory registry but may be persisted
// (opening a history session after a CLI restart), the record is pulled up via the host hook, then returns to the existing
// gateway READY hydration path. Split out of v4-gateway (single responsibility + max-lines).
//
// Semantic key points:
// - runtime activation single-flights to the host lifecycle owner; the full READY watermark is the gateway responsibility;
// - error classification (project rule: never route by error text):
//   fault.subscribe.sessionNotFound (not in the store either / the host does not support recovery)
//   vs fault.subscribe.resumeFailed (recovery failed midway, the original cause kept).
//   The message carries reasonCode - the renderer subscription error block shows lastError directly, no UI change needed.

import type { MessageWithParts } from "@spark/contracts";
import type { SparkWorkspaceRef } from "@spark/shared";

export type ColdSessionResumeOutcome =
  | {
      status: "resumed";
      persistedMessages?: MessageWithParts[];
      disposeOnFailure?: () => Promise<void>;
    }
  | { status: "notFound" };

/** The narrow host-capability surface the coordinator needs (same shape as V4GatewayHost, avoiding a circular import). */
export interface ColdSessionResumeHost {
  resumePersistedSession?(
    sessionId: string,
    resumeThoughtLevel?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
    persistedMessages?: MessageWithParts[],
  ): Promise<ColdSessionResumeOutcome>;
  onDebug?(message: string): void;
  onError?(scope: string, error: unknown, context?: Record<string, unknown>): void;
}

/** Structured error for subscribing to an unavailable session (reasonCode in the file header). */
export class V4SubscribeSessionUnavailableError extends Error {
  constructor(
    readonly sessionId: string,
    readonly reasonCode: "fault.subscribe.sessionNotFound" | "fault.subscribe.resumeFailed",
    detail: string,
    options?: ErrorOptions,
  ) {
    super(`${detail} (${reasonCode})`, options);
    this.name = "V4SubscribeSessionUnavailableError";
  }
}

/** rowsRange `residency: "resident-only"` hits a cold session: callers that read only hot sessions (phone preload) skip by this. */
export class V4SessionNotResidentError extends Error {
  readonly reasonCode = "proto.sessionNotResident";

  constructor(readonly sessionId: string) {
    super(`session is not resident: ${sessionId} (proto.sessionNotResident)`);
    this.name = "V4SessionNotResidentError";
  }
}

export class ColdSessionResumeCoordinator {
  constructor(private readonly host: ColdSessionResumeHost) {}

  ensureResumed(
    sessionId: string,
    resumeThoughtLevel?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
    persistedMessages?: MessageWithParts[],
    onActivated?: (outcome: Extract<ColdSessionResumeOutcome, { status: "resumed" }>) => void,
  ): Promise<MessageWithParts[] | undefined> {
    return this.resume(
      sessionId,
      resumeThoughtLevel,
      workspace,
      additionalDirectories,
      persistedMessages,
      onActivated,
    );
  }

  private async resume(
    sessionId: string,
    resumeThoughtLevel?: string,
    workspace?: SparkWorkspaceRef,
    additionalDirectories?: string[],
    persistedMessages?: MessageWithParts[],
    onActivated?: (outcome: Extract<ColdSessionResumeOutcome, { status: "resumed" }>) => void,
  ): Promise<MessageWithParts[] | undefined> {
    const resume = this.host.resumePersistedSession;
    if (!resume) {
      throw new V4SubscribeSessionUnavailableError(
        sessionId,
        "fault.subscribe.sessionNotFound",
        `Session is not active: ${sessionId}`,
      );
    }
    let outcome: ColdSessionResumeOutcome;
    try {
      outcome = await resume.call(
        this.host,
        sessionId,
        resumeThoughtLevel,
        workspace,
        additionalDirectories,
        persistedMessages,
      );
    } catch (error) {
      this.host.onError?.("v4.subscribe.resume", error, {
        phase: "resumePersistedSession",
        sessionId,
      });
      throw new V4SubscribeSessionUnavailableError(
        sessionId,
        "fault.subscribe.resumeFailed",
        `Failed to resume persisted session ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
    if (outcome.status === "notFound") {
      throw new V4SubscribeSessionUnavailableError(
        sessionId,
        "fault.subscribe.sessionNotFound",
        `Session is not active and not persisted: ${sessionId}`,
      );
    }
    onActivated?.(outcome);
    // Reason for the fix: cold-recovery completion was only observable agent-side. After the lifecycle refactor deleted the flight table
    // together with this diagnostic, callers relying on it to judge "the child session resubscription has cold-recovered" (desktop E2E BGV04)
    // could no longer wait for any completion signal. The onDebug completion fact is kept; the deprecated flight de-dup is not restored.
    this.host.onDebug?.(`cold resume completed session=${sessionId}`);
    return outcome.persistedMessages;
  }
}
