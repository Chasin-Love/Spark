import { create } from "zustand";
import type { DynamicWorkflowClientConfig } from "@spark/shared";
import type { ICodingPlanSubscriptionService } from "@spark/services";
import { logger } from "@/logger.js";

// ============================================================
// The only copy of the dynamic workflow gray-release snapshot in the renderer
// ============================================================
//
// The Host is the only decision maker, and here only the one `{ mode, enabled, source }` it gives is cached:
//   - Fetched only once per app session. The one that sends the request is the loader in Root (the sole owner),
//     and the automation page and run panel only read, and do not each send another;
//   - No forceRefresh. The Host derives the tool policy sent to the CLI from the same 1h snapshot,
//     and a renderer forcing one by itself would make divergence like "the UI has the entry / the model has no tools" possible;
//     to force a refetch, go through refresh();
//   - A failure of the server-side client/configs request is handled by the Host itself by providing onDemand
//     (DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE), and never reaches the catch here;
//   - A failure here is an RPC failure to the Host, handled as disabled, but **the failure is not remembered**: a different service
//     instance will retry. Phone `/remote` gets an unsupported proxy before the workspace bridges, which necessarily throws,
//     and after bridging completes the accessor swaps in a new one, and that time it must be able to correct back.

export type DynamicWorkflowAvailabilityStatus = "loading" | "ready";

export interface DynamicWorkflowAvailabilitySnapshot {
  readonly status: DynamicWorkflowAvailabilityStatus;
  /** Always false during loading: unknown means not offered, and the entry would rather appear half a beat late than flash and then collapse. */
  readonly enabled: boolean;
  /**
   * null when not ready or when fetching failed; `source` is for observation only, distinguishing "server off" from "local override".
   * `offeredMode` is the default mode offered by the server (which option is labeled "default"), and `mode` is the effective mode.
   */
  readonly config: DynamicWorkflowClientConfig | null;
}

interface DynamicWorkflowAvailabilityState extends DynamicWorkflowAvailabilitySnapshot {
  /** First fetch; a no-op once the same service has produced a result, and concurrent calls share the same request. */
  ensureLoaded(service: ICodingPlanSubscriptionService): Promise<void>;
  /** Bypass the latch and the Host's 1h snapshot cache and refetch (forceRefresh). */
  refresh(service: ICodingPlanSubscriptionService): Promise<void>;
  /**
   * Bypass the latch but without forceRefresh: re-read the effective value after the user changes the dynamic workflow choice and the Host reissues the policy
   * (launch.md "The user's choice"). The server's "offer" has not changed, so there is no need to re-pull client/configs.
   */
  reload(service: ICodingPlanSubscriptionService): Promise<void>;
}

const INITIAL_SNAPSHOT: DynamicWorkflowAvailabilitySnapshot = {
  status: "loading",
  enabled: false,
  config: null,
};

let inFlight: Promise<void> | null = null;
/** The service instance that has already produced a result (success or failure); the same instance does not request again. */
let settledService: ICodingPlanSubscriptionService | null = null;

type PublishSnapshot = (snapshot: DynamicWorkflowAvailabilitySnapshot) => void;

async function loadDynamicWorkflowConfig(
  service: ICodingPlanSubscriptionService,
  options: { forceRefresh?: boolean },
  publish: PublishSnapshot,
): Promise<void> {
  try {
    const config = await service.getDynamicWorkflowClientConfig(options);
    publish({ status: "ready", enabled: config.enabled === true, config });
  } catch (error) {
    logger.warn(
      "[dynamic-workflow] Failed to read the gradual rollout snapshot, treating it as not matched",
      error instanceof Error ? error.message : String(error),
    );
    publish({ status: "ready", enabled: false, config: null });
  } finally {
    settledService = service;
  }
}

export const useDynamicWorkflowAvailabilityStore = create<DynamicWorkflowAvailabilityState>(
  (set, get) => ({
    ...INITIAL_SNAPSHOT,

    ensureLoaded(service): Promise<void> {
      if (settledService === service) return Promise.resolve();
      if (inFlight) {
        // The one in flight may be another service (the accessor swaps during phone `/remote` bridging): queue behind it and judge once more.
        // If the one in flight is this very one, settledService already equals it by then, and the recursion immediately hits the no-op above.
        return inFlight.then(() => get().ensureLoaded(service));
      }
      const run = loadDynamicWorkflowConfig(service, {}, set).finally(() => {
        if (inFlight === run) inFlight = null;
      });
      inFlight = run;
      return run;
    },

    refresh(service): Promise<void> {
      return loadDynamicWorkflowConfig(service, { forceRefresh: true }, set);
    },

    reload(service): Promise<void> {
      return loadDynamicWorkflowConfig(service, {}, set);
    },
  }),
);

/** For tests: clear the snapshot and the "result produced" latch. */
export function resetDynamicWorkflowAvailabilityStoreForTests(): void {
  inFlight = null;
  settledService = null;
  useDynamicWorkflowAvailabilityStore.setState({ ...INITIAL_SNAPSHOT });
}
