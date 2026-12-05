import { InMemorySessionEventStore, type SessionEventStorePort } from "@spark/contracts";

/**
 * The event store used by core tests directly reuses the production implementation of contracts, to avoid hand-written stand-ins drifting from production behavior.
 * `unbounded` is chosen here: core tests focus on runtime semantics and do not verify the retention policy, and keeping all events makes assertions easier.
 */
export function createTestSessionEventStore(): SessionEventStorePort {
  return new InMemorySessionEventStore({ retention: "unbounded" });
}
