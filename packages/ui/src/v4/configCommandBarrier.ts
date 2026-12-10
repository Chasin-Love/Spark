export interface ConfigCommandBarrier {
  enqueue<T>(command: () => Promise<T>): Promise<T>;
  wait(): Promise<void>;
}

export const CONFIG_COMMAND_SUPERSEDED = Symbol("config-command-superseded");

export interface LatestConfigCommandScheduler<T> {
  /**
   * Merge not-yet-started config commands of the same kind; a call replaced by a new intent converges as superseded.
   */
  schedule(
    command: () => Promise<T>,
  ): Promise<T | typeof CONFIG_COMMAND_SUPERSEDED>;
  /**
   * Seal the current waiting slot. Called before the send command is enqueued, guaranteeing that sealed configs are ordered before the send,
   * while later configs create a new slot and are ordered after the send.
   */
  seal(): void;
}

/**
 * The ordering barrier between config commands and the send command.
 *
 * Mode/model selection first updates the UI optimistically and then submits the CAS asynchronously; when the user sends right after,
 * sendText may complete before the CAS retry, so the UI shows the new config while the runtime still uses the old one.
 */
export function createConfigCommandBarrier(): ConfigCommandBarrier {
  let pending: Promise<void> = Promise.resolve();

  return {
    enqueue<T>(command: () => Promise<T>): Promise<T> {
      const result = pending.then(command, command);
      pending = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    wait(): Promise<void> {
      return pending;
    },
  };
}

/**
 * Merge "not yet started" config commands of the same kind on the same ordering barrier.
 *
 * Bug cause: rapid clicking on model/thinking depth would queue every intermediate value into the stdio CAS queue; even though the UI
 * is already at the last selection, the runtime still has to process stale intents one by one. Here only slots not yet started are replaced, and commands
 * already sent are not canceled; after sealing before send, the user's action order of config -> send is still strictly preserved.
 */
export function createLatestConfigCommandScheduler<T>(
  barrier: ConfigCommandBarrier,
): LatestConfigCommandScheduler<T> {
  interface Waiter {
    reject: (reason?: unknown) => void;
    resolve: (value: T | typeof CONFIG_COMMAND_SUPERSEDED) => void;
  }
  interface Slot {
    command: () => Promise<T>;
    waiter: Waiter;
  }

  let replaceableSlot: Slot | null = null;

  return {
    schedule(command) {
      return new Promise<T | typeof CONFIG_COMMAND_SUPERSEDED>(
        (resolve, reject) => {
          if (replaceableSlot) {
            replaceableSlot.waiter.resolve(CONFIG_COMMAND_SUPERSEDED);
            replaceableSlot.command = command;
            replaceableSlot.waiter = { reject, resolve };
            return;
          }

          const slot: Slot = {
            command,
            waiter: { reject, resolve },
          };
          replaceableSlot = slot;
          void barrier.enqueue(async () => {
            if (replaceableSlot === slot) {
              replaceableSlot = null;
            }
            const scheduledCommand = slot.command;
            const scheduledWaiter = slot.waiter;
            try {
              scheduledWaiter.resolve(await scheduledCommand());
            } catch (error) {
              scheduledWaiter.reject(error);
            }
          });
        },
      );
    },
    seal() {
      replaceableSlot = null;
    },
  };
}
