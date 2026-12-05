import type {
  ProviderProvisioningErrorCode,
  ProviderProvisioningLaneStatus,
  ProviderProvisioningSourceTrigger,
  ProviderProvisioningTrigger,
} from "@spark/shared";

type ExecuteSync = (trigger: ProviderProvisioningTrigger) => Promise<void>;

type LaneResult = NonNullable<
  Extract<ProviderProvisioningLaneStatus, { lane: "present" }>["lastResult"]
>;

interface Registration {
  readonly id: string;
  readonly execute: ExecuteSync;
  /** The Source device this registration belongs to; the data-sync page finds its lane by it. Old-format connections have no sourceServerId. */
  readonly sourceServerId?: string;
}

interface EnvironmentLane {
  readonly registrations: Map<string, Registration>;
  generation: number;
  completedGeneration: number;
  trigger: ProviderProvisioningTrigger;
  drain: Promise<void> | null;
  /** The result of the most recent execution that truly completed (not taken over by another registration); in memory only, never persisted. */
  lastResult?: LaneResult;
}

/** The executor's failure with a fixed stage code; the coordinator records only the stage code, never remote free text. */
export class ProviderProvisioningExecutionError extends Error {
  constructor(
    message: string,
    readonly errorCode: ProviderProvisioningErrorCode,
  ) {
    super(message);
    this.name = "ProviderProvisioningExecutionError";
  }
}

/**
 * The Main process coordinates only the Environment identity and execution generation; config and credentials are always read fresh and passed by the chosen Host.
 *
 * The data-sync page's latest result and retry (docs/remote/data-sync.md "Model providers (read-only)") both use the lane as the sole data source:
 *
 * ```text
 * register / requestAll / retry ──▶ lane.generation += 1 ──▶ #startDrain (single-flight)
 *                                                            └─ #drain loops until completedGeneration == generation
 *                                                                 each execution end ──▶ lane.lastResult = {at, outcome, errorCode?}
 * getLaneStatus(sourceServerId) ──▶ find the lane with this device registered ──▶ { running: any drain != null, latest lastResult }
 * ```
 *
 * A retry only advances the same lane's generation once more: a retry during execution merges into the current drain's trailing sync,
 * adding no second sync chain and no automatic retry or timeout pass-through. When the merged first-online run fails, the drain ends early,
 * and the retry itself starts another round to execute this generation (see retry).
 */
export class ProviderProvisioningEnvironmentCoordinator {
  readonly #lanes = new Map<string, EnvironmentLane>();
  readonly #now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.#now = options.now ?? Date.now;
  }

  register(
    environmentKey: string,
    registrationId: string,
    execute: ExecuteSync,
    sourceServerId?: string,
  ): {
    initialSync: Promise<void>;
    dispose(): void;
  } {
    const lane = this.#lanes.get(environmentKey) ?? createLane();
    const wasOffline = lane.registrations.size === 0;
    lane.registrations.set(registrationId, {
      id: registrationId,
      execute,
      ...(sourceServerId ? { sourceServerId } : {}),
    });
    this.#lanes.set(environmentKey, lane);
    if (wasOffline) {
      lane.generation += 1;
      lane.trigger = "environment-online";
    }
    const initialSync = this.#startDrain(lane);
    return {
      initialSync,
      dispose: () => {
        lane.registrations.delete(registrationId);
      },
    };
  }

  requestAll(trigger: ProviderProvisioningSourceTrigger): Promise<void> {
    const drains: Promise<void>[] = [];
    for (const lane of this.#lanes.values()) {
      lane.generation += 1;
      lane.trigger = trigger;
      if (lane.registrations.size > 0) drains.push(this.#startDrain(lane));
    }
    return Promise.all(drains).then(() => undefined);
  }

  /**
   * Query lane status by device. With `waitForIdle`, wait for the current drain (including trailing syncs) to finish before returning,
   * so a page opened mid-execution gets this execution's result without polling or timeouts.
   */
  async getLaneStatus(
    sourceServerId: string,
    options: { waitForIdle?: boolean } = {},
  ): Promise<ProviderProvisioningLaneStatus> {
    if (options.waitForIdle) {
      await Promise.all(
        this.#findLanes(sourceServerId).map((lane) => lane.drain?.catch(() => undefined)),
      );
    }
    return this.#readStatus(sourceServerId);
  }

  /**
   * User retry: only when the device has a lane, advance that lane's generation (trigger `user-retry`),
   * wait for the advanced generation to finish, then return the latest status. With no lane, no sync runs at all.
   */
  async retry(sourceServerId: string): Promise<ProviderProvisioningLaneStatus> {
    const lanes = this.#findLanes(sourceServerId);
    if (lanes.length === 0) return { lane: "none" };
    await Promise.all(
      lanes.map(async (lane) => {
        lane.generation += 1;
        lane.trigger = "user-retry";
        const target = lane.generation;
        // Fix: when a retry merged into an in-flight first-online drain, the first failure was thrown straight out of the drain and ended it
        // (first-connect publication barrier, which cannot wait for trailing generations), leaving the retry-advanced generation unexecuted yet returning the first failure's result.
        // The fix: after the drain ends, if this generation is still incomplete, start another round; each round either advances completedGeneration
        // or ends because registrations were cleared - it never spins empty.
        while (lane.completedGeneration < target && lane.registrations.size > 0) {
          // The first-online failure is already recorded on the lane; here we only wait for execution to end.
          await this.#startDrain(lane).catch(() => undefined);
        }
      }),
    );
    return this.#readStatus(sourceServerId);
  }

  /**
   * The same Source connected over different lines forms different lanes (the Environment key derives from transport, see R3 section 8.3.2),
   * so one device may map to multiple lanes; only lanes that still have this device registered count.
   */
  #findLanes(sourceServerId: string): EnvironmentLane[] {
    return [...this.#lanes.values()].filter((lane) =>
      [...lane.registrations.values()].some(
        (registration) => registration.sourceServerId === sourceServerId,
      ),
    );
  }

  /** With multiple lanes: any one executing means running; the latest result comes from the most recent one. */
  #readStatus(sourceServerId: string): ProviderProvisioningLaneStatus {
    const lanes = this.#findLanes(sourceServerId);
    if (lanes.length === 0) return { lane: "none" };
    let lastResult: LaneResult | undefined;
    for (const lane of lanes) {
      if (lane.lastResult && (!lastResult || lane.lastResult.at >= lastResult.at)) {
        lastResult = lane.lastResult;
      }
    }
    return {
      lane: "present",
      running: lanes.some((lane) => lane.drain !== null),
      ...(lastResult ? { lastResult: { ...lastResult } } : {}),
    };
  }

  #startDrain(lane: EnvironmentLane): Promise<void> {
    if (lane.drain) return lane.drain;
    const operation = this.#drain(lane).finally(() => {
      if (lane.drain === operation) lane.drain = null;
    });
    lane.drain = operation;
    return operation;
  }

  async #drain(lane: EnvironmentLane): Promise<void> {
    while (lane.completedGeneration < lane.generation && lane.registrations.size > 0) {
      const targetGeneration = lane.generation;
      const trigger = lane.trigger;
      const registration = lane.registrations.values().next().value as Registration | undefined;
      if (!registration) return;
      try {
        await registration.execute(trigger);
        lane.completedGeneration = targetGeneration;
        lane.lastResult = { at: this.#now(), outcome: "success" };
      } catch (error) {
        // When an executing Host exits, its registration is removed first; if the same Environment still has another Host,
        // it takes over the current generation immediately. Ordinary remote failures do not auto-retry - they wait for the next formal trigger or a user retry.
        if (!lane.registrations.has(registration.id) && lane.registrations.size > 0) continue;
        lane.completedGeneration = targetGeneration;
        lane.lastResult = {
          at: this.#now(),
          outcome: "failed",
          errorCode:
            error instanceof ProviderProvisioningExecutionError
              ? error.errorCode
              : "host-execution-failed",
        };
        // The first sync is the Remote Workspace publication barrier and cannot swallow a failure into ready;
        // sync failures after connection are only recorded on the lane and never thrown from here.
        if (trigger === "environment-online") throw error;
      }
    }
  }
}

function createLane(): EnvironmentLane {
  return {
    registrations: new Map(),
    generation: 0,
    completedGeneration: 0,
    trigger: "environment-online",
    drain: null,
  };
}
