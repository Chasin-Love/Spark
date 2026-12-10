import type { UsageEntitlementSnapshot } from "@spark/shared";
import { hasActiveCodingPlanSnapshot } from "@/CodingPlanUsageRemainingPanel.js";

export type SidebarFooterProfilePlanBadge =
  | {
      audience: "individual";
      snapshot: UsageEntitlementSnapshot;
    }
  | {
      audience: "team";
      snapshot?: never;
    };

export function resolveSidebarFooterProfilePlanBadge({
  hasTeamPlanEntitlement,
  individualEntitlements,
}: {
  hasTeamPlanEntitlement: boolean;
  individualEntitlements: Array<{
    providerId: string;
    snapshot: UsageEntitlementSnapshot | null;
    loading?: boolean;
  }>;
}): SidebarFooterProfilePlanBadge | null {
  const activeIndividualEntitlement = individualEntitlements.find((entitlement) =>
    hasActiveCodingPlanSnapshot(entitlement.snapshot, entitlement.providerId),
  );
  if (activeIndividualEntitlement?.snapshot) {
    return {
      audience: "individual",
      snapshot: activeIndividualEntitlement.snapshot,
    };
  }

  if (individualEntitlements.some((entitlement) => entitlement.loading)) {
    return null;
  }

  // The avatar-side badge shows only confirmed entitlements. Personal entitlements show the plan tier; team shows only when there is no personal entitlement but a team one.
  // The current connection method or historical selectedKey must not serve as a Team fallback, or switching families would wrongly show Team.
  return hasTeamPlanEntitlement ? { audience: "team" } : null;
}

export function resolveSidebarFooterPlanBadgeLabel(
  snapshot: UsageEntitlementSnapshot | null,
): string | null {
  if (!snapshot || snapshot.unavailableReason === "no_plan") {
    return null;
  }

  const rawLabel =
    snapshot.quota?.level?.trim() || snapshot.subscription?.details[0]?.productName?.trim() || null;
  if (!rawLabel) {
    return null;
  }

  const withoutPrefix = rawLabel.replace(/^glm\s+coding\s+/i, "").trim();
  const normalized = withoutPrefix || rawLabel;
  return normalized.length > 0 ? normalizePlanBadgeWordCasing(normalized) : null;
}

function normalizePlanBadgeWordCasing(label: string): string {
  if (!/^[a-z][a-z0-9 -]*$/i.test(label)) {
    return label;
  }

  return label.replace(/\b[a-z][a-z0-9]*\b/gi, (word) => {
    if (word.length <= 1) {
      return word.toUpperCase();
    }
    return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
  });
}
