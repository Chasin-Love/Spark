import type { SessionEvent } from "@spark/contracts";
import type { ConversationSnapshot } from "@spark/shared/forge-protocol-v4";
import type { ProductProjection } from "../product-projection.js";

export interface CandidateHydrationInput {
  /** Only an unpublished candidate may be passed, never the publisher current authoritative projection. */
  projection: ProductProjection;
  events: readonly SessionEvent[];
  initialBytesUpperBound: number;
  measureWireSnapshot(snapshot: ConversationSnapshot): number;
}

/** null means the candidate does not satisfy the cap; the caller must discard the candidate and strictly replay again. */
export type CandidateHydrationResult = number | null;

export interface ConversationWireIdentity {
  topic: string;
  logEpoch: string;
}

export interface ConversationInputAdmission {
  admissionSeq: number;
  admittedAt: number;
  queueItemId: string;
}
