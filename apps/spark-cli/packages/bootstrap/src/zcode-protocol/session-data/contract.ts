// The cli-session-data outward contract: the narrow host interface the v4/storage/sessionData/* execution face depends on.
// Spec: docs/superpowers/specs/2026-10-24-project-management.md "delete data thoroughly".
import type { SessionStorePort } from "@spark/contracts";
import type { SessionDataFilesPort } from "@spark/adapters/storage";

export interface SessionDataHost {
  store: Required<
    Pick<SessionStorePort, "listOwnedSessionTrees" | "listArtifactReferrers" | "purgeSessions">
  >;
  files: SessionDataFilesPort;
  /** Whether a session loaded in this process is busy; null when not loaded. */
  residency(sessionId: string): "busy" | "idle" | null;
  /** Release the run state of a loaded idle session; no session.removed is published (the session is still a live fact until deletion succeeds). */
  release(sessionId: string): Promise<void>;
  /** Remove from all sessions-index projections of this process; done even when the session is not loaded, preventing resurrection in the next snapshot. */
  forgetIndexed(sessionId: string): void;
}
