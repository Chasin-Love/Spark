import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getModelProviderFamilySpec,
  type CodingPlanStaticTeamProduct,
  type EnterpriseCodingPlanPricingResponse,
  type ProviderFamilyDomain,
} from "@spark/shared";
import { useOptionalServices } from "@/hooks/useServices.js";
import { isRemoteWorkspaceDisconnectedError } from "@/lib/remoteWorkspaceServiceError.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";
import { logger } from "@/logger.js";
import {
  resolveEnterpriseCodingPlanProductList,
  type EnterpriseCodingPlanProductDisplay,
} from "@/settings/model-provider-section/enterpriseCodingPlanProducts.js";
import { normalizeErrorMessage } from "@/settings/model-provider-section/useCodingPlanProducts.js";

interface EnterpriseCodingPlanProductsState {
  snapshot: EnterpriseCodingPlanProductsSnapshot | null;
  loading: boolean;
  error: string | null;
}

export interface EnterpriseCodingPlanProductsSnapshot {
  productList: EnterpriseCodingPlanProductDisplay[];
  raw: EnterpriseCodingPlanPricingResponse;
  authenticated: boolean;
  /** The static catalog controls the purchase banner, and live pricing must not be used to fabricate products missing from the catalog. */
  staticProductIds?: string[];
}

export function shouldRetainEnterprisePricingSnapshotForRefresh(
  snapshot: EnterpriseCodingPlanProductsSnapshot | null,
  authenticated: boolean,
): boolean {
  return snapshot?.authenticated === authenticated;
}

export function resolveEnterprisePricingFailureSnapshot({
  currentSnapshot,
  authenticated,
  staticProducts,
  family = "bigmodel",
}: {
  currentSnapshot: EnterpriseCodingPlanProductsSnapshot | null;
  authenticated: boolean;
  staticProducts: CodingPlanStaticTeamProduct[] | undefined;
  family?: ProviderFamilyDomain;
}): EnterpriseCodingPlanProductsSnapshot | null {
  if (shouldRetainEnterprisePricingSnapshotForRefresh(currentSnapshot, authenticated)) {
    return currentSnapshot;
  }
  if (!Array.isArray(staticProducts)) {
    return null;
  }
  const raw: EnterpriseCodingPlanPricingResponse = { productList: [] };
  return {
    raw,
    productList: tagEnterpriseProductsFamily(
      resolveEnterpriseCodingPlanProductList(staticProducts, raw.productList),
      family,
    ),
    authenticated,
  };
}

/**
 * Tag the enterprise plan display list with a family marker (zai / bigmodel).
 * Downstream visibility functions (appendSubscribedTeamPlanItems and so on) need to find the corresponding
 * codingPlanItem and team key prefix by family; the original list had no family field and could only be derived from
 * bigmodelCodingPlan, so the zai team plan could not render.
 */
function tagEnterpriseProductsFamily(
  products: EnterpriseCodingPlanProductDisplay[],
  family: ProviderFamilyDomain,
): EnterpriseCodingPlanProductDisplay[] {
  return products.map((product) => ({ ...product, family }));
}

/**
 * The original hook served only the bigmodel family, with getStaticTeamProducts hardcoding
 * the read of the bigmodelCodingPlan bucket and getEnterprisePricing not passing family.
 * After zai family symmetrization, the hook accepts a family parameter:
 *   - read the static bucket by family (zaiCodingPlan / bigmodelCodingPlan)
 *   - pass family to service.getEnterprisePricing, which routes to the corresponding provider accordingly
 * When family is omitted it stays bigmodel, backward compatible with existing call sites.
 */
export function useEnterpriseCodingPlanProducts({
  enabled,
  authenticated,
  family = "bigmodel",
  staticOnly = false,
}: {
  enabled: boolean;
  /** The not-logged-in purchase banner reads only the public static catalog, and does not request live pricing. */
  staticOnly?: boolean;
  authenticated: boolean;
  family?: ProviderFamilyDomain;
}) {
  const services = useOptionalServices();
  const service = services?.codingPlanSubscriptionService;
  const authScope = useSparkStoreWithDefault(
    (state) => (state.user ? state.user.id + ":" + state.authSessionSeq : "signed-out"),
    "unscoped",
  );
  // Reason: an auth boolean cannot distinguish two accounts or the same account logging in again, and the old catalog must be isolated by the full identity.
  const scope = useMemo(() => ({}), [service, family, authenticated, authScope, staticOnly]);
  const owner = useRef({ scope, enabled, mounted: true });
  owner.current = { scope, enabled, mounted: true };
  const codingPlanProviderId = getModelProviderFamilySpec(family).individualCodingPlanProviderId;
  const [owned, setOwned] = useState<{ scope: object; state: EnterpriseCodingPlanProductsState }>({
    scope,
    state: {
      snapshot: null,
      loading: enabled,
      error: null,
    },
  });
  // Isolate immediately at render time, and do not wait for effect cleanup, otherwise logout would still expose the old organization for one frame.
  const state =
    owned.scope === scope ? owned.state : { snapshot: null, loading: enabled, error: null };
  const setState = useCallback(
    (
      next:
        | EnterpriseCodingPlanProductsState
        | ((state: EnterpriseCodingPlanProductsState) => EnterpriseCodingPlanProductsState),
    ) => {
      if (owner.current.scope !== scope || !owner.current.mounted) return;
      setOwned((previous) => ({
        scope,
        state:
          typeof next === "function"
            ? next(
                previous.scope === scope
                  ? previous.state
                  : { snapshot: null, loading: enabled, error: null },
              )
            : next,
      }));
    },
    [scope, enabled],
  );

  const refresh = useCallback(
    async (_options?: { force?: boolean }) => {
      if (!enabled) {
        setState((current) => ({
          snapshot: current.snapshot,
          loading: false,
          error: null,
        }));
        return;
      }
      if (!service) {
        setState({
          snapshot: null,
          loading: false,
          error: "service_unavailable",
        });
        return;
      }

      setState((current) => ({
        // When switching enterprise/personal and on login state refresh, the plan area should not be replaced by a whole-block loading;
        // keep the previous round's enterprise plan data, so the refresh state shows only on the refresh button and local card states.
        // But public pricing and logged-in pricing have different field semantics, and when switching the auth source the old data must be discarded,
        // otherwise the upgrade Coding Plan list page would keep showing unauthenticated plan results.
        snapshot: shouldRetainEnterprisePricingSnapshotForRefresh(current.snapshot, authenticated)
          ? current.snapshot
          : null,
        loading: true,
        error: null,
      }));

      try {
        // The static catalog is display config, and pricing is the authoritative source of subscription identity and live prices.
        // The two must be requested independently, to keep a gray environment lacking new config fields from blocking the recovery of an already purchased Team Plan.
        const [staticResult, pricingResult] = await Promise.allSettled([
          service.getStaticTeamProducts(),
          staticOnly
            ? Promise.resolve<EnterpriseCodingPlanPricingResponse>({ productList: [] })
            : service.getEnterprisePricing({ authenticated, family }),
        ]);
        // Reason: after logout, a family or service switch, an old network response must not revive the previous identity's catalog.
        if (owner.current.scope !== scope || !owner.current.enabled || !owner.current.mounted)
          return;
        const staticProducts =
          staticResult.status === "fulfilled"
            ? Object.prototype.hasOwnProperty.call(staticResult.value, codingPlanProviderId)
              ? staticResult.value[codingPlanProviderId]
              : undefined
            : undefined;
        const raw: EnterpriseCodingPlanPricingResponse =
          pricingResult.status === "fulfilled" ? pricingResult.value : { productList: [] };
        const pricingError = pricingResult.status === "rejected" ? pricingResult.reason : null;
        if (pricingError) {
          const message = normalizeErrorMessage(pricingError);
          setState((current) => ({
            // A pricing refresh failure means the live state is unknown, and must not overwrite with the static catalog or an empty list
            // the previous round's valid subscription identity and prices under the same auth state; only on the first failure is the static disabled card shown.
            snapshot: resolveEnterprisePricingFailureSnapshot({
              currentSnapshot: current.snapshot,
              authenticated,
              staticProducts,
              family,
            }),
            loading: false,
            error: message,
          }));
          if (!isRemoteWorkspaceDisconnectedError(pricingError)) {
            logger.warn("[useEnterpriseCodingPlanProducts] Failed to read the enterprise live pricing", {
              authenticated,
              error: message,
            });
          }
          return;
        }
        setState({
          snapshot: {
            raw,
            staticProductIds: staticProducts?.map((product) => product.productId) ?? [],
            productList: tagEnterpriseProductsFamily(
              resolveEnterpriseCodingPlanProductList(staticProducts, raw.productList),
              family,
            ),
            authenticated,
          },
          loading: false,
          error: pricingError ? normalizeErrorMessage(pricingError) : null,
        });
        if (
          staticResult.status === "rejected" &&
          !isRemoteWorkspaceDisconnectedError(staticResult.reason)
        ) {
          logger.warn("[useEnterpriseCodingPlanProducts] Failed to read the team static config, falling back to live pricing", {
            authenticated,
            error: normalizeErrorMessage(staticResult.reason),
          });
        }
      } catch (error) {
        const message = normalizeErrorMessage(error);
        // The remote workspace shell renders briefly before the attachment is bound; at that time the error from the disconnected proxy is
        // an expected initialization wait state, and should not pass itself off as a pricing fault. Real RPC errors still keep warn.
        if (!isRemoteWorkspaceDisconnectedError(error)) {
          logger.warn("[useEnterpriseCodingPlanProducts] Failed to read the enterprise Coding Plan products", {
            authenticated,
            error: message,
          });
        }
        setState((current) => ({
          // If the snapshot were cleared directly when the enterprise pricing API fails,
          // switching to the team plan page would leave only "No purchasable coding plans", and the user could not tell whether the API failed or there are truly no products.
          // Keep the previously visible plans and explicitly throw the error to the UI, to avoid disguising a recoverable refresh failure as an empty list.
          snapshot: shouldRetainEnterprisePricingSnapshotForRefresh(current.snapshot, authenticated)
            ? current.snapshot
            : null,
          loading: false,
          error: message,
        }));
      }
    },
    [authenticated, codingPlanProviderId, enabled, family, service, staticOnly, scope, setState],
  );

  useEffect(() => {
    owner.current.mounted = true;
    void refresh();
    return () => {
      owner.current.mounted = false;
    };
  }, [refresh]);

  return useMemo(
    () => ({
      ...state,
      refresh,
    }),
    [refresh, state],
  );
}
