/**
 * The in-process shared cache of the Computer Use Helper permission status.
 *
 * Why it is needed: the permission status has two consumers — the settings page's "computer control" section and the composer's resident entry button.
 * The two used to each hold their own useCuaPermissionStatus instance, each polling and each keeping its own sticky probe snapshot,
 * so the same TCC authorization on one machine could show as different states in the two places, with double the request volume.
 * Here "last result + in-flight dedupe + sticky probe" is converged into a single truth slotted by workspace.
 *
 * Refresh is event-driven, not timed polling (entering the page / the app regaining focus / an explicit refresh),
 * triggered by useCuaPermissionStatus. The cache survives component unmounts: re-entering the settings page first renders the last authorization state,
 * instead of flashing "unknown" from null and then jumping to granted.
 */
import { isCuaPermissionStatusAvailable } from "@spark/services";
import type {
  CuaPermissionStatus,
  CuaPermissionStatusQueryOptions,
  CuaPermissionStatusResult,
  ICuaPermissionService,
} from "@spark/services";

import {
  persistCuaPermissionStatus,
  readCachedCuaPermissionStatus,
} from "./cuaPermissionStatusCache.js";

export interface CuaPermissionStatusSnapshot {
  /** The result of the last successful query; null = this workspace has never obtained any status. */
  status: CuaPermissionStatusResult | null;
  /**
   * Whether status may be used for decisions. false while a query is in flight or the last query failed:
   * display may keep using lastKnown, but an action like "Open System Settings" must wait for a fresh result.
   */
  fresh: boolean;
  /**
   * Whether there is already definite displayable content. A cold-start cache hit qualifies, and once a real result has been obtained it only rises, never falls.
   *
   * The division of labor with fresh: fresh expresses "whether the current value was just confirmed", and falls back to false at the start of every query;
   * if display followed it, the authorization button would flip back and forth between "Open System Settings" and "Verifying…",
   * with the button width jumping along. settled is dedicated to display, avoiding that jitter.
   */
  settled: boolean;
}

/**
 * The snapshot returned when no slot is hit. useSyncExternalStore requires getSnapshot's return value to be reference-stable,
 * and a freshly built object each time would trigger infinite rerenders, so one is lazily built and reused.
 *
 * Its first value comes from the cross-process cache: the in-process slot is empty after a restart, and if the first frame were still null, the settings page's two
 * permission rows would first render the authorization buttons and then lose them all when the first query returns (row-height collapse). A TCC authorization belongs to the Helper bundle, not a
 * workspace, so this cache is the current best guess for any workspace; "not yet confirmed" is expressed by fresh=false.
 */
let initialSnapshotCache: CuaPermissionStatusSnapshot | null = null;

function initialSnapshot(): CuaPermissionStatusSnapshot {
  if (!initialSnapshotCache) {
    const cached = readCachedCuaPermissionStatus();
    initialSnapshotCache = { status: cached, fresh: false, settled: cached !== null };
  }
  return initialSnapshotCache;
}

interface Slot {
  snapshot: CuaPermissionStatusSnapshot;
  inFlight: boolean;
  /** A new refresh request arrives while a query is in flight: merged into one catch-up query, not issued concurrently. */
  rerunRequested: boolean;
  /** An active screenshot is an explicit user intent, only OR-merged in; reset right after consumption, executed at most once per round. */
  pendingFunctionalProbe: boolean;
  /** The backoff retry timer for a transient unavailability; always undefined in the steady state. */
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The retries already spent, indexing TRANSIENT_RETRY_DELAYS_MS. */
  retryAttempt: number;
  /**
   * The ready snapshot: once fully-ready has been observed (both TCC items granted + both functional probes ok),
   * later read-only refreshes keep using the confirmed-ok probe results as long as both TCC items are still granted.
   * A read-only query never runs the screenshot probe anyway (upstream shouldRunCuaScreenCaptureProbe requires an explicit
   * includeFunctionalProbes), and faithfully pushing down a false would erase the previously measured readiness conclusion.
   * A real degradation (TCC revoked / Helper unavailable) takes the else branch, clears the sticky and publishes faithfully.
   */
  stickyReady: CuaPermissionStatus | null;
}

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();

/**
 * Isomorphic with the settings page's helperContextKey: the permission belongs to (workspace path, workspace identity).
 * NUL-separated, so spaces inside a path never let different workspaces collide into one slot.
 */
export function cuaPermissionStatusKey(workspacePath: string, workspaceIdentity?: string): string {
  return [workspacePath, workspaceIdentity?.trim() ?? ""].join("\u0000");
}

export function subscribeCuaPermissionStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCuaPermissionStatusSnapshot(key: string | null): CuaPermissionStatusSnapshot {
  if (!key) return initialSnapshot();
  return slots.get(key)?.snapshot ?? initialSnapshot();
}

/** Test reset: the module-level cache survives across test cases. */
export function resetCuaPermissionStatusStoreForTest(): void {
  for (const slot of slots.values()) clearTransientRetry(slot);
  slots.clear();
  listeners.clear();
  initialSnapshotCache = null;
}

function ensureSlot(key: string): Slot {
  const existing = slots.get(key);
  if (existing) return existing;
  const created: Slot = {
    snapshot: initialSnapshot(),
    inFlight: false,
    rerunRequested: false,
    pendingFunctionalProbe: false,
    retryTimer: undefined,
    retryAttempt: 0,
    stickyReady: null,
  };
  slots.set(key, created);
  return created;
}

function clearTransientRetry(slot: Slot): void {
  if (slot.retryTimer) clearTimeout(slot.retryTimer);
  slot.retryTimer = undefined;
}

function publish(slot: Slot, snapshot: CuaPermissionStatusSnapshot): void {
  if (
    slot.snapshot.status === snapshot.status &&
    slot.snapshot.fresh === snapshot.fresh &&
    slot.snapshot.settled === snapshot.settled
  )
    return;
  slot.snapshot = snapshot;
  for (const listener of listeners) listener();
}

/**
 * Display-state ready: both TCC items granted. The settings page's permission rows and the composer entry button share this criterion,
 * so one authorization shows the same in both places.
 *
 * Why display state does not look at the functional probes: a read-only refresh, by upstream contract, never runs the screenshot probe
 * (shouldRunCuaScreenCaptureProbe requires an explicit includeFunctionalProbes; an active screenshot must be a
 * user intent), so screenCaptureProbeOk is always false, and judging display by it would condemn an authorized user to
 * permanently pending. A real unavailability (TCC recorded the grant but WindowServer never released the pixels, etc.) surfaces as the tool call's ordinary
 * MCP error to the model; the Renderer never guesses permissions from resident queries or error text.
 */
export function isCuaPermissionTccGranted(result: CuaPermissionStatusResult | null): boolean {
  return (
    !!result &&
    "accessibility" in result &&
    result.accessibility === "granted" &&
    result.screenRecording === "granted"
  );
}

/**
 * Runtime end-to-end ready: both TCC items granted **and** both functional probes actually measured ok.
 * It can hold only right after one explicit active probe (authorization return / verification after a Helper restart),
 * so it is used only as the recording condition of the sticky snapshot below, never as the display criterion.
 */
function isFunctionallyReady(result: CuaPermissionStatusResult | null): boolean {
  return (
    !!result &&
    "accessibility" in result &&
    result.accessibility === "granted" &&
    result.accessibilityProbeOk === true &&
    result.screenRecording === "granted" &&
    result.screenCaptureProbeOk === true
  );
}

/** Applies the sticky probe and returns the result actually published. */
function withStickyProbes(slot: Slot, result: CuaPermissionStatusResult): CuaPermissionStatusResult {
  if (!("accessibility" in result)) {
    slot.stickyReady = null;
    return result;
  }
  if (isFunctionallyReady(result)) {
    slot.stickyReady = result;
    return result;
  }
  if (
    slot.stickyReady &&
    result.accessibility === "granted" &&
    result.screenRecording === "granted"
  ) {
    return {
      ...result,
      accessibilityProbeOk: slot.stickyReady.accessibilityProbeOk,
      screenCaptureProbeOk: slot.stickyReady.screenCaptureProbeOk,
    };
  }
  slot.stickyReady = null;
  return result;
}

/**
 * The backoff retry intervals (ms) for a transient unavailability.
 *
 * Why it is needed: main-side getStatus faithfully returns unavailable while the Helper host is not yet running
 * (see packages/services/src/node.ts). A Helper cold start / the recreate right after the plugin is enabled both
 * fall into this window — measured locally at about 3 seconds from installed to ready. Event-driven refresh samples only on mount / focus /
 * explicit refresh, and treating such a sample as final would leave the composer entry red-dotted + "error" and unclickable, with
 * the user stuck inside the app and no self-healing path. The old polling implementation was saved by the next sampling round; here a bounded backoff replaces it:
 * about 7 seconds total covers the cold-start window, and once spent, the error is reported faithfully, with no timers produced in the steady state.
 */
const TRANSIENT_RETRY_DELAYS_MS = [1000, 2000, 4000];

/**
 * Schedules one backoff retry; returns false when the budget is spent, and the caller publishes the result faithfully.
 * The retry carries no options: an active screenshot probe is an explicit user intent and must not be amplified by automatic retries.
 */
function scheduleTransientRetry(slot: Slot, params: FetchCuaPermissionStatusParams): boolean {
  const delay = TRANSIENT_RETRY_DELAYS_MS[slot.retryAttempt];
  if (delay === undefined) {
    // Reset, so the next real event (focus / refresh / remount) gets the full retry budget again.
    slot.retryAttempt = 0;
    return false;
  }
  slot.retryAttempt += 1;
  clearTransientRetry(slot);
  slot.retryTimer = setTimeout(() => {
    slot.retryTimer = undefined;
    const { service, workspacePath, workspaceIdentity } = params;
    fetchCuaPermissionStatus({ service, workspacePath, workspaceIdentity, mode: "retry" });
  }, delay);
  return true;
}

export interface FetchCuaPermissionStatusParams {
  service: ICuaPermissionService;
  workspacePath: string;
  workspaceIdentity?: string;
  options?: CuaPermissionStatusQueryOptions;
  /**
   * "refresh" (default) = the external state may have just changed (focus return, Helper restart, plugin toggle), and an in-flight query
   * may be reading the old world, so one catch-up is a must;
   * "ensure" = only requires "one fresh result exists" (component mount), and rides along when a query is already in flight,
   * otherwise the settings page and the composer entry mounting one after another would each queue up and waste one extra host RPC;
   * "retry" = the store's own backoff retry, and it **does not reset the retry count** — otherwise every retry would regain a full budget,
   * and the bounded backoff would degrade into fixed-interval infinite polling.
   */
  mode?: "refresh" | "ensure" | "retry";
}

/**
 * Pulls the permission status once and writes it into the shared cache. Concurrent calls for the same workspace are merged: at most one catch-up is recorded while one is in flight,
 * so a native authorization prompt / switching back and forth to system settings producing consecutive focuses never stacks the AX + screenshot probes into a chain.
 */
export function fetchCuaPermissionStatus(params: FetchCuaPermissionStatusParams): void {
  const { service, workspacePath, workspaceIdentity, options, mode = "refresh" } = params;
  const key = cuaPermissionStatusKey(workspacePath, workspaceIdentity);
  const slot = ensureSlot(key);
  slot.pendingFunctionalProbe ||= options?.includeFunctionalProbes === true;
  if (slot.inFlight) {
    if (mode === "refresh") slot.rerunRequested = true;
    return;
  }
  // A real event (mount / focus / explicit refresh) takes over the sampling: cancel the queued backoff retry and zero out the budget.
  // retry itself never goes through here — otherwise every retry would regain a full budget and the bounded backoff would become infinite polling.
  if (mode !== "retry") {
    clearTransientRetry(slot);
    slot.retryAttempt = 0;
  }
  slot.inFlight = true;
  const includeFunctionalProbes = slot.pendingFunctionalProbe;
  slot.pendingFunctionalProbe = false;
  // During a query the old result is not decision-grade: the user may have just changed the authorization in system settings, or the Helper may be mid-swap.
  publish(slot, { status: slot.snapshot.status, fresh: false, settled: slot.snapshot.settled });

  let completed: CuaPermissionStatusResult | null = null;
  void Promise.resolve()
    .then(() => service.getStatus(workspacePath, workspaceIdentity, { includeFunctionalProbes }))
    .then((result) => {
      completed = result;
    })
    .catch(() => {
      // Keep the lastKnown display; the backoff retry below converges it.
    })
    .finally(() => {
      slot.inFlight = false;
      if (slot.rerunRequested) {
        // A refresh landed mid-query: the old result may come from the pre-restart Helper, so it is not published and only one fresh query is added.
        slot.rerunRequested = false;
        fetchCuaPermissionStatus({ service, workspacePath, workspaceIdentity });
        return;
      }
      // A query failure / the Helper not yet running are both environmental transients, not authorization finals. While retry budget remains, keep the previous state
      // (fresh=false means unconfirmed) and let the backoff retry converge it.
      //
      // Once the budget is spent, the two branches end differently, stated here faithfully:
      // - the result is unavailable (the Helper truly cannot start) → falls to the faithful publish below, and the UI shows the error state;
      // - the query rejected (RPC channel failure) → falls into `if (!completed)`, keeping only lastKnown + fresh=false and
      //   **producing no error final state**. On a cold start with no cache, the entry stays at starting and the settings page at "Verifying"
      //   until the next real event (focus / remount / explicit refresh) samples again. This is deliberate: a channel failure
      //   says "we do not know the permission state", not "the permission has a problem", and rendering it as a red error would mislead the user into
      //   re-authorizing. The cost is no visible error hint under this failure, which happens only while the RPC keeps failing.
      const transient = !completed || !isCuaPermissionStatusAvailable(completed);
      if (transient && scheduleTransientRetry(slot, params)) {
        publish(slot, {
          status: slot.snapshot.status,
          fresh: false,
          settled: slot.snapshot.settled,
        });
        return;
      }
      if (!completed) {
        // Rejected with the retry budget spent: keep lastKnown + fresh=false and wait for the next real event (see above).
        publish(slot, {
          status: slot.snapshot.status,
          fresh: false,
          settled: slot.snapshot.settled,
        });
        return;
      }
      slot.retryAttempt = 0;
      const published = withStickyProbes(slot, completed);
      publish(slot, { status: published, fresh: true, settled: true });
      // For the next cold start's first screen. unavailable is ignored inside persist: the Helper being down is an environment state,
      // and remembering it would only keep the next cold start's first screen wrong for longer.
      persistCuaPermissionStatus(published);
    });
}
