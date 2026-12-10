import type { AccountProviderUnavailableReason } from "@spark/shared/account-provider-state";

/**
 * The account-unavailability reason answers only "why unavailable".
 *
 * After the provider-refactor the UI only saw availability=unavailable + entitled=false:
 * "not logged in", "not connected", "credential fetch/validation failed" and "server says no such plan entitlement" were flattened into one thing, so
 * a logged-in user without a plan was shown as "not connected". The reason must ship with the State so the UI doesn't
 * guess with a second request (an unavailable provider won't issue another entitlement query).
 */
export type { AccountProviderUnavailableReason } from "@spark/shared/account-provider-state";

/**
 * Real-time account facts, not a config Overlay, and never written into user settings.
 * current means matching the current account access context: Start may be true alongside the current paid plan; Off-Peak does not define it.
 */
export interface AccountProviderState {
  readonly availability: "available" | "pending" | "unavailable" | "unknown";
  readonly entitled: boolean;
  /** Meaningful only when availability === "unavailable"; unknown means this round could not determine the cause. */
  readonly unavailableReason?: AccountProviderUnavailableReason;
  readonly current?: boolean;
  /** The account/connection identity of the same snapshot, for state-change isolation only; not persisted, holds no credentials. */
  readonly connectionKey?: string;
  /** Unix seconds; same unit as billing effective_at. */
  readonly effectiveAt?: number;
}

export type AccountProviderStates = Readonly<Record<string, AccountProviderState>>;
