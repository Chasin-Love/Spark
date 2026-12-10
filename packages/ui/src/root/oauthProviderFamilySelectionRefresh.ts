import type { IServiceAccessor } from "@spark/services";
import type { AccountProviderState } from "@spark/provider";
import type {
  AppSettings,
  OAuthAccountAvailability,
  OAuthProviderId,
  UsageEntitlementSnapshot,
  SparkAccountAccess,
  SparkProviderAccountAccess,
} from "@spark/shared";
import { getModelProviderFamilySpec, resolveStartPlanFamilyFromOAuthProvider } from "@spark/shared";
import { logger } from "@/logger.js";
import { resolveAccountProviderInspectionAccess } from "@/lib/accountProviderAccess.js";
import {
  type ModelProviderFamilyConnectionSelection,
  resolveAutomaticModelProviderFamilyConnectionSelection,
} from "@/lib/modelProviderFamilyConnectionSelection.js";

import { getEnterprisePricingProductsOrEmpty } from "@/root/oauthTeamPricing.js";

/**
 * Corrects a providerFamilyDomain that the current account cannot use, returning the corrected settings; returns them unchanged when no correction is needed.
 *
 * Bug cause: when not logged in, "Skip" on the API Key page writes the selected domain (such as zai); after logging in through the domestic entry (zai_cn),
 * login completion and startup restore both keep this value the account cannot use. The account's Start and personal/team plans therefore
 * are all not the current execution connection, the upgrade entry opens the Z.ai purchase page by zai, and the official site always shows
 * "等待 App 的登录信息" ("Waiting for the App's login info") for a zai_cn login. Signing out clears the domain, so it recovers only after the user logs in again.
 * Fix: when the account's usable families (linked materials + the Start family of the login channel) do not include the current domain, and no connection selection has been saved
 * under that domain, treat it as a pre-login leftover and change it to the account's own family. Judged only by the local session snapshot,
 * without depending on the network; the write follows the settings CAS and is never cleared to null, to avoid a logged-in user being sent back to the login page by the login entry guard.
 */
async function correctUnusableProviderFamilyDomain(
  services: IServiceAccessor,
  settings: AppSettings,
  availability: OAuthAccountAvailability,
): Promise<AppSettings> {
  const current = settings.providerFamilyDomain;
  if (!current || !availability.loginProvider) return settings;
  const startFamily = resolveStartPlanFamilyFromOAuthProvider(availability.loginProvider);
  if (availability.families.includes(current) || current === startFamily) return settings;
  // An already-saved selection under that domain is the user's explicit intent (such as the link of the selected linked plan having become invalid), and per spec only a hint is shown,
  // with no automatic switch. An automatic sign-out does not clear the domain, so login completion also must not treat it as a pre-login leftover.
  if (settings.providerFamilyConnectionSelections?.[current]) return settings;
  const next = availability.families[0] ?? startFamily;
  if (!next) return settings;
  try {
    await services.settingService.update(
      {
        providerFamilyDomain: next,
        providerFamilyDomainUpdatedAt: Date.now(),
        providerFamilyDomainMigrated: true,
      },
      {
        providerFamilyDomain: current,
        providerFamilyConnectionSelections: settings.providerFamilyConnectionSelections,
        providerFamilyDomainUpdatedAt: settings.providerFamilyDomainUpdatedAt ?? 0,
      },
    );
  } catch (error) {
    // A CAS conflict means another writer (user switch, sign-out) has already changed the settings first; do not overwrite it, and later continue by the latest settings.
    logger.warn("[Root] Settings changed while correcting the provider family, continuing with the latest settings", {
      name: error instanceof Error ? error.name : "unknown",
    });
    return services.settingService.get();
  }
  logger.info("[Root] Corrected the provider family that the current account cannot use", {
    loginProvider: availability.loginProvider,
    from: current,
    to: next,
  });
  return services.settingService.get();
}

async function getUsageEntitlementSnapshotOrNull(params: {
  services: IServiceAccessor;
  providerId: string;
  accountAccess?: SparkProviderAccountAccess | SparkAccountAccess;
}): Promise<UsageEntitlementSnapshot | null> {
  try {
    return await params.services.usageStatsService.getEntitlementSnapshot({
      includeSubscription: true,
      preferredProviderId: params.providerId,
      accountAccess: params.accountAccess,
      allowDisabledPreferredProvider: true,
      requirePreferredProvider: true,
      allowEnvApiKey: false,
    });
  } catch (error) {
    logger.warn("[Root] Failed to refresh the entitlement snapshot after sign-in", {
      providerId: params.providerId,
      error,
    });
    return null;
  }
}

async function refreshAccountProviderAccesses(params: {
  services: IServiceAccessor;
  providerIds: readonly string[];
  reason: string;
}): Promise<{
  accesses: ReadonlyMap<string, SparkProviderAccountAccess | SparkAccountAccess>;
  states: ReadonlyMap<string, AccountProviderState>;
  refreshed: boolean;
  error?: unknown;
}> {
  const providerSettingsService = params.services.providerSettingsService;

  try {
    const view = await providerSettingsService.refresh(params.reason);
    const accesses = new Map(
      params.providerIds.flatMap((providerId) => {
        const resolved = resolveAccountProviderInspectionAccess(view, providerId);
        if (!resolved) return [];
        const access = resolved.access;
        // Login/startup checks are read-only plan queries. A static mode would be resolved through execution-time current,
        // treating an unselected or pending Start as the current Coding query; here the plan itself must be queried explicitly.
        const query: SparkProviderAccountAccess | SparkAccountAccess =
          access.mode === "start-plan" || access.mode === "individual-coding-plan"
            ? { type: "zhipu-account", family: access.accountType, planKind: access.mode }
            : access;
        return [[providerId, query] as const];
      }),
    );
    return {
      refreshed: true,
      accesses,
      states: new Map(
        view.providers.flatMap((provider) =>
          provider.accountState ? [[provider.providerId, provider.accountState] as const] : [],
        ),
      ),
    };
  } catch (error) {
    logger.warn("[Root] Failed to refresh the Account Provider access identity", {
      providerIds: params.providerIds,
      error,
    });
    return { refreshed: false, accesses: new Map(), states: new Map(), error };
  }
}

export async function refreshLatestModelProviderFamilySelectionAfterLogin(params: {
  provider: OAuthProviderId;
  services: IServiceAccessor;
}): Promise<ModelProviderFamilyConnectionSelection | null> {
  const availability = await params.services.oauthService.getAccountAvailability();
  const currentSettings = await correctUnusableProviderFamilyDomain(
    params.services,
    await params.services.settingService.get(),
    availability,
  );
  const domain = currentSettings.providerFamilyDomain ?? availability.families[0] ?? null;
  if (!domain) return null;
  const saved = currentSettings.providerFamilyConnectionSelections?.[domain];
  // A saved selection represents user intent; even if the link is lost it must not automatically switch to another plan.
  if (saved) {
    // Sign-out keeps each family's selection but clears the current family; re-login restores only usable families and does not overwrite the original selection.
    if (!currentSettings.providerFamilyDomain && availability.families.includes(domain)) {
      await params.services.settingService.update(
        {
          providerFamilyDomain: domain,
          providerFamilyDomainUpdatedAt: Date.now(),
          providerFamilyDomainMigrated: true,
        },
        {
          providerFamilyDomain: currentSettings.providerFamilyDomain,
          providerFamilyConnectionSelections: currentSettings.providerFamilyConnectionSelections,
          providerFamilyDomainUpdatedAt: currentSettings.providerFamilyDomainUpdatedAt ?? 0,
        },
      );
    }
    return saved;
  }
  if (!availability.families.includes(domain)) return null;
  const familySpec = getModelProviderFamilySpec(domain);
  const expectedAccountSettings = {
    providerFamilyDomain: currentSettings.providerFamilyDomain,
    providerFamilyConnectionSelections: currentSettings.providerFamilyConnectionSelections,
    // Reason: re-selecting the same identity does not change the mapping, and a late operation must still be rejected by the in-lock version.
    providerFamilyDomainUpdatedAt: currentSettings.providerFamilyDomainUpdatedAt ?? 0,
  };
  const codingPlanProviderId = familySpec.individualCodingPlanProviderId;
  const startPlanProviderId = familySpec.startPlanProviderId;
  const codingPlanProviderIds = [
    familySpec.individualCodingPlanProviderId,
    familySpec.startPlanProviderId,
    familySpec.teamCodingPlanProviderId,
  ];
  const { accesses, states, refreshed } = await refreshAccountProviderAccesses({
    services: params.services,
    providerIds: codingPlanProviderIds,
    reason: "oauth-login-entitlement",
  });
  if (!refreshed) return null;
  // A refresh after login may still be waiting for the old Team to supply an organization; unknown is not a first connection that can be re-selected by sort order.
  if (
    !currentSettings.providerFamilyConnectionSelections?.[domain] &&
    codingPlanProviderIds.every((id) => states.get(id)?.availability === "unknown")
  )
    return null;

  const [codingPlanEntitlement, startPlanEntitlement, teamProducts] = await Promise.all([
    getUsageEntitlementSnapshotOrNull({
      services: params.services,
      providerId: codingPlanProviderId,
      accountAccess: accesses.get(codingPlanProviderId),
    }),
    getUsageEntitlementSnapshotOrNull({
      services: params.services,
      providerId: startPlanProviderId,
      accountAccess: accesses.get(startPlanProviderId),
    }),
    getEnterprisePricingProductsOrEmpty(params.services, domain),
  ]);
  // An old Start connection keeps only read access, and is not deleted or automatically replaced with a paid connection on the ground of entitlement invalidation.
  const selection = resolveAutomaticModelProviderFamilyConnectionSelection({
    providerFamilyDomain: domain,
    codingPlanEntitlement,
    startPlanEntitlement,
    teamProducts,
    codingPlanAvailable: states.has(codingPlanProviderId)
      ? states.get(codingPlanProviderId)!.availability === "available"
      : undefined,
    startPlanAvailable: states.has(startPlanProviderId)
      ? states.get(startPlanProviderId)!.availability === "available"
      : undefined,
  });
  if (!selection) {
    return null;
  }

  const currentAccount = await params.services.oauthService.getAccountAvailability();
  if (
    currentAccount.userId !== availability.userId ||
    currentAccount.sessionRevision !== availability.sessionRevision
  )
    return null;
  await params.services.settingService.update(
    {
      providerFamilyDomain: domain,
      providerFamilyDomainUpdatedAt: Date.now(),
      providerFamilyDomainMigrated: true,
      providerFamilyConnectionSelections: {
        ...currentSettings.providerFamilyConnectionSelections,
        [domain]: selection,
      },
    },
    expectedAccountSettings,
  );
  return selection;
}

export async function refreshRestoredOAuthProviderFamilyAfterStartup(params: {
  activeProvider: OAuthProviderId | null;
  services: IServiceAccessor;
  refreshAppSettings?: () => Promise<void>;
}): Promise<ModelProviderFamilyConnectionSelection | null> {
  if (!params.activeProvider) return null;
  const availability = await params.services.oauthService.getAccountAvailability();
  const storedSettings = await params.services.settingService.get();
  const settings = await correctUnusableProviderFamilyDomain(
    params.services,
    storedSettings,
    availability,
  );
  // The Root's settings cache updates only on explicit refresh; after a correction it must be synced, otherwise the UI still shows by the old domain.
  if (settings !== storedSettings) await params.refreshAppSettings?.();
  const domain = settings.providerFamilyDomain ?? availability.families[0] ?? null;
  if (!domain) return null;
  const saved = settings.providerFamilyConnectionSelections?.[domain];
  if (saved) {
    if (!settings.providerFamilyDomain) {
      await refreshLatestModelProviderFamilySelectionAfterLogin({
        provider: params.activeProvider,
        services: params.services,
      });
      await params.refreshAppSettings?.();
    }
    // Reason: being unavailable at startup is not an invalidation that happened during this run, and must not replace the user's saved connection on their behalf.
    // Refreshing account facts still runs as usual; only the click action of a later real invalidation hint is allowed to select a replacement plan.
    try {
      await params.services.providerSettingsService.refresh("oauth-restore-entitlement");
    } catch (error) {
      logger.warn("[Root] The start-up account refresh failed, keeping the original connection", { error });
    }
    return saved;
  }
  try {
    // First-time initialization is followed only when there truly is no selection; this entry keeps the unknown protection and conditional write for old connections pending migration.
    const selection = await refreshLatestModelProviderFamilySelectionAfterLogin({
      provider: params.activeProvider,
      services: params.services,
    });
    if (selection) await params.refreshAppSettings?.();
    return selection;
  } catch (error) {
    logger.warn("[Root] The start-up connection initialization failed", { error });
    return null;
  }
}
