import { type UsageEntitlementSnapshot } from "@spark/shared";
import type { ProviderSettingsFormProvider } from "@/lib/providerSettingsFormTypes.js";

export function pickCodingPlanEntitlementProvider(
  codingPlanProvider: ProviderSettingsFormProvider | null | undefined,
): ProviderSettingsFormProvider | null {
  // Reason for the fix: Coding Plan and a plain API Key are two independent entries.
  // Entitlement and model entries follow only the plan account Provider; a subscription state must never be inferred from an ordinary vendor Key.
  return codingPlanProvider ?? null;
}

export function hasActiveUsageEntitlementSnapshot(
  snapshot: UsageEntitlementSnapshot | null,
  providerId?: string,
): boolean {
  return resolveUsageEntitlementOutcome(snapshot, providerId) === "active";
}

export type UsageEntitlementOutcome = "active" | "inactive" | "unknown";

/** Only the authoritative no_plan is read as invalid; network, auth and incomplete snapshots all stay unknown. */
export function resolveUsageEntitlementOutcome(
  snapshot: UsageEntitlementSnapshot | null,
  providerId?: string,
): UsageEntitlementOutcome {
  if (!snapshot) return "unknown";
  if (providerId && snapshot.provider?.id && snapshot.provider.id !== providerId) {
    return "unknown";
  }
  if (snapshot.unavailableReason === "no_plan") return "inactive";
  // A quota or remaining quota does not prove a subscription; for both personal and team, the subscription summary returned by the service proves the entitlement.
  return snapshot.subscription?.details.length ? "active" : "unknown";
}
