import {
  ProviderConfig,
  ProviderConfigMap,
  ZhipuAccountAccessConfig,
  type ModelId,
  type ProviderId,
} from "./config/index.js";
import type {
  AccountProviderResolveInput,
  AccountProviderResolver,
} from "./account-provider-service.js";
import type {
  AccountProviderState,
  AccountProviderUnavailableReason,
} from "./account-provider-state.js";

export type AccountProviderConnectionResult = {
  /** After account/org identity changes, the old snapshot must not be reused; this is for the current resolution round only and never enters config. */
  readonly resetPrevious?: boolean;
  /** Derived execution entries own no independent entitlement; at publish time they inherit the parent Provider's final entitlement. */
  readonly entitlementSourceProviderId?: ProviderId;
  readonly current?: boolean;
  readonly connectionKey?: string;
  readonly effectiveAt?: number;
} & (
  | {
      readonly providerId: ProviderId;
      readonly status: "available" | "pending";
      readonly models?: readonly ModelId[];
    }
  | {
      readonly providerId: ProviderId;
      readonly status: "unavailable" | "unknown";
      /** Carried only when status === "unavailable"; unknown means this round could not determine the cause. */
      readonly unavailableReason?: AccountProviderUnavailableReason;
    }
);

export interface ResolveAccountProviderConfigsInput {
  readonly configuredProviders: ProviderConfigMap;
  readonly previousProviders: ProviderConfigMap;
  readonly connections: readonly AccountProviderConnectionResult[];
}

export type AccountProviderConnectionResolver = (
  input: Omit<AccountProviderResolveInput, "previousProviders">,
) => Promise<readonly AccountProviderConnectionResult[]>;

export function createAccountProviderConfigResolver(
  resolveConnections: AccountProviderConnectionResolver,
): AccountProviderResolver {
  return async (input) => {
    const connections = await resolveConnections({
      configRevision: input.configRevision,
      configuredProviders: input.configuredProviders,
      reasons: input.reasons ?? [],
    });
    const providers = resolveAccountProviderConfigs({
      configuredProviders: input.configuredProviders,
      previousProviders: input.previousProviders,
      connections,
    });
    const states: Record<string, AccountProviderState> = {};
    const connectionByProviderId = indexConnections(input.configuredProviders, connections);
    const resolveState = (connection: AccountProviderConnectionResult): AccountProviderState => {
      const existing = states[connection.providerId];
      if (existing) return existing;
      const previous = connection.resetPrevious
        ? undefined
        : input.previousStates?.[connection.providerId];
      const access = providers.get(connection.providerId)?.access;
      const sourceId = connection.entitlementSourceProviderId;
      const sourceConnection = sourceId ? connectionByProviderId.get(sourceId) : undefined;
      // Bug root cause: a derived entry once consumed the parent's raw availability, hard-judging unknown as unentitled,
      // while the parent here kept last-known-good, splitting the same round's Registry state. Derived state must read the parent's
      // final published facts after identity isolation and last-known-good, never maintain a second entitlement judgment.
      const inheritedState = sourceConnection ? resolveState(sourceConnection) : undefined;
      // unknown keeps only the last displayed facts; current always comes from this round's selection and must not resurrect an old connection.
      const unavailableReason = inheritedState
        ? inheritedState.unavailableReason
        : connection.status === "unknown" && previous
          ? previous.unavailableReason
          : connection.status === "unavailable"
            ? connection.unavailableReason
            : undefined;
      const availability = inheritedState
        ? inheritedState.entitled
          ? "available"
          : "unavailable"
        : connection.status === "unknown" && previous
          ? previous.availability
          : connection.status;
      const state = Object.freeze({
        ...(connection.status === "unknown" && !inheritedState ? previous : {}),
        availability,
        entitled: access?.type === "zhipu-account" && access.entitled === true,
        ...(unavailableReason === undefined ? {} : { unavailableReason }),
        ...(connection.current === undefined ? {} : { current: connection.current }),
        connectionKey: connection.connectionKey,
        ...(connection.effectiveAt === undefined ? {} : { effectiveAt: connection.effectiveAt }),
      });
      states[connection.providerId] = state;
      return state;
    };
    for (const connection of connections) resolveState(connection);
    return Object.freeze({ providers, states: Object.freeze(states) });
  };
}

/** Converts the account connection result into the third-layer Account Provider Config used by the Registry. */
export function resolveAccountProviderConfigs(
  input: ResolveAccountProviderConfigsInput,
): ProviderConfigMap {
  const connectionByProviderId = indexConnections(input.configuredProviders, input.connections);
  const resolvedByProviderId = new Map<ProviderId, ProviderConfig>();
  const resolving = new Set<ProviderId>();
  const resolveProvider = (providerId: ProviderId): ProviderConfig | undefined => {
    const existing = resolvedByProviderId.get(providerId);
    if (existing) return existing;
    const configured = input.configuredProviders.get(providerId);
    if (!configured || configured.access?.type !== "zhipu-account") return undefined;
    if (resolving.has(providerId)) {
      throw new Error(`Account Provider entitlement inheritance has a cycle: ${providerId}`);
    }
    resolving.add(providerId);
    const connection = connectionByProviderId.get(providerId) ?? {
      providerId,
      status: "unknown" as const,
    };
    let resolved: ProviderConfig;
    if (connection.entitlementSourceProviderId) {
      const source = resolveProvider(connection.entitlementSourceProviderId);
      // A derived entry inherits only the parent's final Overlay for this round. Parent unknown already applied
      // last-known-good in the normal branch above; when the parent's identity changes, resetPrevious clears the old entitlement first, so no old Team is resurrected here.
      resolved = createEntitlementOverlay(
        source?.access?.type === "zhipu-account" && source.access.entitled === true,
      );
    } else if (connection.status === "available" || connection.status === "pending") {
      if (configured.access.mode === "start-plan") {
        resolved = new ProviderConfig({
          // An explicitly empty model list is this round's authoritative result; the invalidated old allowlist must not be kept.
          access: new ZhipuAccountAccessConfig({ entitled: connection.status === "available" }),
          builtinModelIds: normalizeModelIds(connection.models),
        });
      } else {
        resolved = createEntitlementOverlay(connection.status === "available");
      }
    } else if (connection.status === "unavailable") {
      resolved = createEntitlementOverlay(false);
    } else {
      resolved =
        (connection.resetPrevious ? undefined : input.previousProviders.get(providerId)) ??
        createEntitlementOverlay(false);
    }
    resolving.delete(providerId);
    resolvedByProviderId.set(providerId, resolved);
    return resolved;
  };

  const resolved: Array<readonly [ProviderId, ProviderConfig]> = [];
  for (const [providerId, configured] of input.configuredProviders.entries()) {
    if (configured.access?.type !== "zhipu-account") continue;
    const provider = resolveProvider(providerId);
    if (provider) resolved.push([providerId, provider]);
  }
  return new ProviderConfigMap(resolved);
}

function createEntitlementOverlay(entitled: boolean): ProviderConfig {
  return new ProviderConfig({ access: new ZhipuAccountAccessConfig({ entitled }) });
}

function indexConnections(
  configuredProviders: ProviderConfigMap,
  connections: readonly AccountProviderConnectionResult[],
): ReadonlyMap<ProviderId, AccountProviderConnectionResult> {
  const result = new Map<ProviderId, AccountProviderConnectionResult>();
  for (const connection of connections) {
    if (result.has(connection.providerId)) {
      throw new Error(`Duplicate Account Provider connection result: ${connection.providerId}`);
    }
    const configured = configuredProviders.get(connection.providerId);
    if (!configured) {
      throw new Error(`Account connection points to an unconfigured Provider: ${connection.providerId}`);
    }
    if (!isAccountConstrainedProvider(configured)) {
      throw new Error(`Account connection points to a Provider that is not an Account Provider: ${connection.providerId}`);
    }
    const sourceId = connection.entitlementSourceProviderId;
    if (sourceId === connection.providerId) {
      throw new Error(`An Account Provider cannot inherit its own entitlement: ${connection.providerId}`);
    }
    if (sourceId && !configuredProviders.get(sourceId)) {
      throw new Error(`The source Provider for Account Provider entitlement is not configured: ${connection.providerId} -> ${sourceId}`);
    }
    result.set(connection.providerId, connection);
  }
  return result;
}

function isAccountConstrainedProvider(config: ProviderConfig): boolean {
  return config.access?.type === "zhipu-account";
}

function normalizeModelIds(values: readonly ModelId[] | null | undefined): readonly ModelId[] {
  const result: ModelId[] = [];
  for (const value of values ?? []) {
    const modelId = value.trim();
    if (!modelId) continue;
    result.push(modelId);
  }
  return Object.freeze(result);
}
