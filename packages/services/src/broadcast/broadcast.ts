import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Broadcast message
 *
 * Used for cross-window state sync. Sent from a Renderer, it goes host -> main -> other hosts -> the corresponding Renderer.
 */
export interface BroadcastMessage {
  /** Channel name, such as "state:theme", "state:locale" */
  channel: string;
  /** Message payload */
  payload: unknown;
  /** ID of the sending source window (filled by BroadcastHub; the receiver can use it to skip itself) */
  sourceWindowId?: number;
}

/** Temporary reservation of a cross-window opaque claim; the token is used for safe commit/release. */
export interface BroadcastClaimLease {
  key: string;
  token: string;
}

export type BroadcastClaimAcquireResult =
  | { status: "acquired"; lease: BroadcastClaimLease }
  | { status: "busy"; retryAfterMs: number }
  | { status: "committed" }
  | { status: "unavailable" };

/**
 * Broadcast service interface
 *
 * Path: Renderer → (RPC call) → Host → (parentPort) → Main(BroadcastHub)
 *       → (postMessage) → other Hosts → (RPC event onMessage) → the corresponding Renderer
 */
export interface IBroadcastService {
  /** Sends a broadcast message */
  send(message: BroadcastMessage): Promise<void>;
  /** Requests a temporary reservation with a token; busy can be retried after retryAfterMs. */
  acquireClaim(key: string): Promise<BroadcastClaimAcquireResult>;
  /** Commits a reservation as a permanent claim for the lifetime of the app process. */
  commitClaim(lease: BroadcastClaimLease): Promise<void>;
  /** Releases a not-yet-committed reservation by token; a late token does not affect a later winner. */
  releaseClaim(lease: BroadcastClaimLease): Promise<void>;
  /** Atomically occupies an opaque key within the current app process; for the same key only the first call returns true. */
  tryClaim(key: string): Promise<boolean>;
  /** Receives broadcasts from other windows */
  onMessage: Event<BroadcastMessage>;
}

export const IBroadcastService = createServiceDescriptor<IBroadcastService>(
  ServiceChannels.Broadcast,
);
