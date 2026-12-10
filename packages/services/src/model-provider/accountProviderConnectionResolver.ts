import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
  type OAuthStartPlanMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  AccountProviderUnavailableReason,
  AccountProviderConnectionResolver,
  AccountProviderConnectionResult,
  ProviderConfigSnapshot,
  ProviderSource,
} from "@spark/provider";
import { AccountProviderService, createAccountProviderConfigResolver } from "@spark/provider";
import {
  resolveStartPlanFamilyFromOAuthProvider,
  type ApiClient,
  type ProviderFamilyConnectionSelectionSettings,
  type ProviderFamilyDomain,
  type SparkAccountAccess,
  type SparkProviderAccountAccess,
} from "@spark/shared";
import type {
  CodingPlanAvailabilityProvider,
  CodingPlanAvailabilityResult,
  CodingPlanUnavailableReason,
} from "#src/model-provider/codingPlanProviderAvailability.js";
import {
  validateBigModelAccountProviderAvailability,
  validateZaiAccountProviderAvailability,
} from "#src/model-provider/codingPlanProviderAvailability.js";

export interface AccountProviderConnectionSettings {
  readonly providerFamilyDomain: ProviderFamilyDomain | null;
  readonly selections: ProviderFamilyConnectionSelectionSettings;
  /** The Host's old connection import cannot yet determine identity; runtime fact only, not written to config or protocol. */
  readonly unresolvedFamilies?: readonly ProviderFamilyDomain[];
}

export interface AccountProviderFamilyAvailabilityInput {
  readonly family: ProviderFamilyDomain;
  readonly providers: readonly CodingPlanAvailabilityProvider[];
  readonly selections: ProviderFamilyConnectionSelectionSettings;
}

export type AccountProviderFamilyAvailabilityResolver = (
  input: AccountProviderFamilyAvailabilityInput,
) => Promise<Partial<Record<string, CodingPlanAvailabilityResult>>>;

export interface AccountProviderConnectionResolverOptions {
  readonly loadSessionRevision: () => Promise<string | null>;
  readonly readSettings: () => Promise<AccountProviderConnectionSettings>;
  readonly loadCodingPlanApiKey: (
    providerId: string,
    family: ProviderFamilyDomain,
    accountIdentity: string,
    forceRefresh: boolean,
  ) => Promise<string | null>;
  readonly loadAccountIdentity: (family: ProviderFamilyDomain) => Promise<string | null>;
  /** Start identity is separate from paid plans: a domestic unlinked account has only Start material. */
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
  readonly resolveFamilyAvailability: AccountProviderFamilyAvailabilityResolver;
}

export interface CodingPlanFamilyAvailabilityResolverOptions {
  readonly apiClient: ApiClient;
  readonly loadOAuthAccountMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthAccountMaterial | null>;
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
  readonly credentialService?: {
    load(key: string): Promise<string | null>;
  };
}

export interface AccountProviderConfigSourceOptions extends AccountProviderConnectionResolverOptions {
  readonly configSource: ProviderSource<ProviderConfigSnapshot>;
}

/**
 * off-peak and highspeed are not standalone plans, but execution entries derived from a "connected personal/team Coding Plan":
 * their request-time auth comes from the ticket and the boost-card JWT respectively, and they have no verifiable plan Key themselves.
 * So they neither enter the Coding Plan availability check nor are compared against the mode directly by selection.kind.
 */
function isCodingPlanDerivedMode(mode: string | undefined): mode is "off-peak" | "highspeed" {
  return mode === "off-peak" || mode === "highspeed";
}

/**
 * Whether Start belongs to the current account access context. When a family is initialized it still goes by providerFamilyDomain.
 * Bug cause: when a domestic login is not linked to BigModel, providerFamilyDomain stays empty, so Start is never current and
 * the Registry does not publish its models. In that case judge by the Start family matching the login channel; only one Start is current at any time.
 */
function isStartPlanFamilyCurrent(
  providerFamilyDomain: ProviderFamilyDomain | null,
  family: ProviderFamilyDomain,
  material: OAuthStartPlanMaterial | null,
): boolean {
  if (!material?.accountIdentity.trim()) return false;
  return (
    (providerFamilyDomain ?? resolveStartPlanFamilyFromOAuthProvider(material.loginProvider)) ===
    family
  );
}

/**
 * Project the existing account domain, connection mode and plan entitlements uniformly into the domain-layer Connection Result.
 *
 * This adapter stores no credentials. The physical source of the Personal Coding Plan Key is decided by the injecting side;
 * Start/Team dynamic credentials continue to be read per request by the existing availability dependency.
 */
export function createAccountProviderConnectionResolver(
  options: AccountProviderConnectionResolverOptions,
): AccountProviderConnectionResolver {
  let previousScopes = new Map<string, string>();
  return async ({ configuredProviders, reasons = [] }) => {
    const sessionRevision = await options.loadSessionRevision();
    const settings = structuredClone(await options.readSettings());
    const forceCredentialRefresh = reasons.some(isCredentialRefreshReason);
    const accountIdentityByFamily = new Map<ProviderFamilyDomain, Promise<string | null>>();
    const loadAccountIdentity = (family: ProviderFamilyDomain) => {
      const existing = accountIdentityByFamily.get(family);
      if (existing) return existing;
      const pending = options.loadAccountIdentity(family).then((identity) => {
        const normalized = identity?.trim() ?? "";
        return normalized || null;
      });
      accountIdentityByFamily.set(family, pending);
      return pending;
    };
    const startPlanMaterialByFamily = new Map<
      ProviderFamilyDomain,
      Promise<OAuthStartPlanMaterial | null>
    >();
    const loadStartPlanMaterial = (family: ProviderFamilyDomain) => {
      const existing = startPlanMaterialByFamily.get(family);
      if (existing) return existing;
      const pending = options.loadStartPlanMaterial(family);
      startPlanMaterialByFamily.set(family, pending);
      return pending;
    };
    const availabilityByProviderId = new Map<string, CodingPlanAvailabilityResult>();

    for (const family of ["zai", "bigmodel"] as const) {
      const configured = configuredProviders
        .entries()
        .flatMap(([providerId, config]) =>
          config.access?.type === "zhipu-account" &&
          config.access.accountType === family &&
          config.access.mode &&
          !isCodingPlanDerivedMode(config.access.mode)
            ? [{ providerId, config, planKind: config.access.mode }]
            : [],
        );
      if (configured.length === 0) continue;

      // Old team identity completion restricts only paid access; Start depends only on the currently logged-in account.
      const queryable = configured.filter(({ providerId, planKind }) => {
        if (settings.unresolvedFamilies?.includes(family) && planKind !== "start-plan") {
          availabilityByProviderId.set(providerId, { kind: "unknown" });
          return false;
        }
        return true;
      });
      if (queryable.length === 0) continue;

      const accountIdentity = await loadAccountIdentity(family);
      const startPlanIdentity =
        (await loadStartPlanMaterial(family))?.accountIdentity.trim() || null;
      // Bug cause: Start once shared the family identity with paid plans, so a domestic unlinked account had its whole family judged not connected.
      // Start looks only at its own material; paid plans still require direct login or linked material.
      const identityOf = (planKind: string) =>
        planKind === "start-plan" ? startPlanIdentity : accountIdentity;
      const connected = queryable.filter(({ planKind }) => identityOf(planKind));
      for (const { providerId, planKind } of queryable) {
        if (identityOf(planKind)) continue;
        availabilityByProviderId.set(providerId, {
          kind: "unavailable",
          reason: "coding_plan_not_connected",
        });
      }
      if (connected.length === 0) continue;

      const availabilityProviders = await Promise.all(
        connected.map(async ({ providerId, planKind }) => ({
          providerId,
          family,
          planKind,
          apiKey:
            planKind !== "team-coding-plan" && accountIdentity
              ? await options
                  .loadCodingPlanApiKey(providerId, family, accountIdentity, forceCredentialRefresh)
                  .catch(() => null)
              : null,
        })),
      );
      const resolved = await options.resolveFamilyAvailability({
        family,
        providers: availabilityProviders,
        selections: settings.selections,
      });
      for (const { providerId } of connected) {
        availabilityByProviderId.set(providerId, resolved[providerId] ?? { kind: "unknown" });
      }
    }

    const connections: AccountProviderConnectionResult[] = [];
    const scopes = new Map<string, string>();
    for (const [providerId, config] of configuredProviders.entries()) {
      const access = config.access;
      if (access?.type !== "zhipu-account") continue;
      if (!access.accountType || !access.mode) {
        connections.push({ providerId, status: "unavailable" });
        continue;
      }
      const selection = settings.selections[access.accountType];
      const startPlanMaterial =
        access.mode === "start-plan" ? await loadStartPlanMaterial(access.accountType) : null;
      // Start's scope and connection key use the Start identity; a domestic unlinked account has an empty paid identity, and two new accounts must not share a scope.
      const identity =
        access.mode === "start-plan"
          ? (startPlanMaterial?.accountIdentity ?? null)
          : await loadAccountIdentity(access.accountType);
      // last-known-good holds only for the same account and the same Team identity. A network failure after switching accounts must not revive old entitlements.
      const scope = JSON.stringify([
        identity,
        // A derived entry follows the current plan; its last-known-good scope must also include the full Team identity.
        // Otherwise after switching Team the parent would fail closed while the derived entry might keep using the old Team's entitlements.
        (access.mode === "team-coding-plan" || isCodingPlanDerivedMode(access.mode)) &&
        selection?.kind === "team-coding-plan"
          ? [selection.organizationId, selection.projectId, selection.productId]
          : null,
      ]);
      scopes.set(providerId, scope);
      const resetPrevious =
        previousScopes.has(providerId) && previousScopes.get(providerId) !== scope;
      if (isCodingPlanDerivedMode(access.mode)) {
        const selectedPlanKind = selection?.kind;
        const entitlementSource =
          settings.providerFamilyDomain === access.accountType &&
          (selectedPlanKind === "individual-coding-plan" || selectedPlanKind === "team-coding-plan")
            ? configuredProviders
                .entries()
                .find(
                  ([, candidate]) =>
                    candidate.access?.type === "zhipu-account" &&
                    candidate.access.accountType === access.accountType &&
                    candidate.access.mode === selectedPlanKind,
                )
            : undefined;
        const sourceProviderId = entitlementSource?.[0];
        const availability = sourceProviderId
          ? (availabilityByProviderId.get(sourceProviderId) ?? { kind: "unknown" as const })
          : undefined;
        connections.push({
          providerId,
          status: availability?.kind ?? "unavailable",
          ...(sourceProviderId ? { entitlementSourceProviderId: sourceProviderId } : {}),
          ...(resetPrevious ? { resetPrevious: true } : {}),
        });
        continue;
      }
      const availability = availabilityByProviderId.get(providerId) ?? {
        kind: "unknown" as const,
      };
      connections.push({
        providerId,
        status: availability.kind,
        // The reason must be published together with the connection result. Without the reason the UI could only show "logged in but no plan"
        // as "not connected" too.
        ...(availability.kind === "unavailable"
          ? {
              unavailableReason: resolveAccountUnavailableReason(availability.reason),
            }
          : {}),
        // Start follows the login identity and paid plans follow the connection selection; both can be current at once, and no entitlement or config is rewritten.
        current:
          access.mode === "start-plan"
            ? isStartPlanFamilyCurrent(
                settings.providerFamilyDomain,
                access.accountType,
                startPlanMaterial,
              )
            : settings.providerFamilyDomain === access.accountType &&
              selection?.kind === access.mode,
        // Two Teams share a Provider ID, so the observer must compare by the full identity in the same snapshot,
        // and must not mistake a manual plan/account switch for the original plan expiring. It enters only the Account State, not the Config.
        connectionKey: createHash("sha256")
          .update(
            JSON.stringify([
              identity,
              access.accountType,
              access.mode === "start-plan" ? { kind: "start-plan" } : (selection ?? null),
            ]),
          )
          .digest("hex"),
        ...("models" in availability ? { models: availability.models } : {}),
        ...("effectiveAt" in availability ? { effectiveAt: availability.effectiveAt } : {}),
        ...(resetPrevious ? { resetPrevious: true } : {}),
      });
    }
    // An entitlement query may span an account/plan switch, and old settings plus a new identity would be stitched into a publishable result.
    // Verify this round's scope before publishing; on failure previousScopes must not advance either, or the next round would
    // mistake an unpublished account for last-known-good. Retry continues to be driven by the existing refresh events.
    const identitiesUnchanged = await Promise.all(
      [...accountIdentityByFamily].map(
        async ([family, captured]) =>
          (await captured) === ((await options.loadAccountIdentity(family))?.trim() || null),
      ),
    );
    const startPlanMaterialsUnchanged = await Promise.all(
      [...startPlanMaterialByFamily].map(async ([family, captured]) =>
        isSameOAuthAccountMaterial(await captured, await options.loadStartPlanMaterial(family)),
      ),
    );
    const latestSettings = await options.readSettings();
    const latestSessionRevision = await options.loadSessionRevision();
    if (
      sessionRevision !== latestSessionRevision ||
      identitiesUnchanged.some((unchanged) => !unchanged) ||
      startPlanMaterialsUnchanged.some((unchanged) => !unchanged) ||
      !isDeepStrictEqual(settings, latestSettings)
    ) {
      throw new Error("The connection or identity changed during the account lookup, dropping the stale result");
    }
    previousScopes = scopes;
    return Object.freeze(connections);
  };
}

function isCredentialRefreshReason(reason: string): boolean {
  // ProviderSettingsFacade adds a settings: prefix to login refresh reasons; missing that match would keep
  // reusing an invalidated Key after re-login on the same account. Match exactly on the last segment of the reason; ordinary refreshes still reuse the cache.
  return (
    reason.includes("oauth-callback") || reason.split(":").at(-1) === "oauth-login-entitlement"
  );
}

/**
 * Project the Coding Plan availability reason into an account-domain reason.
 * Account State is a generic cross-family fact and does not directly reuse the Coding Plan internal enum;
 * the UI depends only on the stable semantics here and knows nothing about the plan query implementation.
 */
function resolveAccountUnavailableReason(
  reason: CodingPlanUnavailableReason,
): AccountProviderUnavailableReason {
  switch (reason) {
    case "coding_plan_not_authenticated":
      return "not-authenticated";
    case "coding_plan_not_connected":
      return "not-connected";
    case "coding_plan_auth_failed":
      return "credential-failed";
    case "coding_plan_not_entitled":
      return "not-entitled";
  }
}

/** Assemble the Config, account connection resolution and the third-layer Account Provider Config Source. */
export function createAccountProviderConfigSource(
  options: AccountProviderConfigSourceOptions,
): AccountProviderService {
  return new AccountProviderService({
    configSource: options.configSource,
    resolve: createAccountProviderConfigResolver(createAccountProviderConnectionResolver(options)),
  });
}

/** Produce the Family Availability Port with the currently stable Plan query implementation. */
export function createCodingPlanFamilyAvailabilityResolver(
  options: CodingPlanFamilyAvailabilityResolverOptions,
): AccountProviderFamilyAvailabilityResolver {
  return async ({ family, providers, selections }) => {
    const accountMaterial = await options.loadOAuthAccountMaterial(family);
    const startPlanMaterial = await options.loadStartPlanMaterial(family);
    const context = {
      apiClient: options.apiClient,
      credentialService: options.credentialService,
      accountMaterial,
      startPlanMaterial,
      providerFamilyConnectionSelections: selections,
    };
    const result = await (family === "zai"
      ? validateZaiAccountProviderAvailability(providers, context)
      : validateBigModelAccountProviderAvailability(providers, context));
    if (
      !isSameOAuthAccountMaterial(
        accountMaterial,
        await options.loadOAuthAccountMaterial(family),
      ) ||
      !isSameOAuthAccountMaterial(startPlanMaterial, await options.loadStartPlanMaterial(family))
    )
      throw new Error("project_token_scope_invalidated");
    return result;
  };
}

/**
 * Project the Active Model's static Access constraints onto the current account connection.
 *
 * Team scope and account version must not be frozen into the Model: after an account switch the old Model would be wrongly invalidated.
 * The current selection is re-read on every request; dynamic access facts are returned only when family and mode are compatible.
 */
export async function resolveCurrentAccountAccess(input: {
  readonly access: SparkProviderAccountAccess;
  readonly readSettings: () => Promise<AccountProviderConnectionSettings>;
  readonly loadAccountIdentity: (family: ProviderFamilyDomain) => Promise<string | null>;
  readonly loadStartPlanMaterial: (
    family: ProviderFamilyDomain,
  ) => Promise<OAuthStartPlanMaterial | null>;
}): Promise<SparkAccountAccess | null> {
  const settings = await input.readSettings();
  const { accountType, mode } = input.access;
  if (mode === "start-plan") {
    // Use the same judgment as the Account State's current, so model calls and quota queries do not diverge from the settings page.
    if (
      !isStartPlanFamilyCurrent(
        settings.providerFamilyDomain,
        accountType,
        await input.loadStartPlanMaterial(accountType),
      )
    )
      return null;
    return { type: "zhipu-account", family: accountType, planKind: "start-plan" };
  }
  if (settings.providerFamilyDomain !== accountType) return null;
  const selection = settings.selections[accountType];
  if (!selection) return null;
  if (isCodingPlanDerivedMode(mode)) {
    if (selection.kind !== "individual-coding-plan" && selection.kind !== "team-coding-plan") {
      return null;
    }
  } else if (selection.kind !== mode) {
    return null;
  }
  if (!(await input.loadAccountIdentity(accountType))?.trim()) return null;
  if (selection.kind === "team-coding-plan") {
    return {
      type: "zhipu-account",
      family: accountType,
      planKind: selection.kind,
      productId: selection.productId,
      organizationId: selection.organizationId,
      projectId: selection.projectId,
    };
  }
  return {
    type: "zhipu-account",
    family: accountType,
    planKind: selection.kind,
  };
}
