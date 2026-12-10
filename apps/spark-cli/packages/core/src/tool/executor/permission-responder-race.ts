// The concurrency race between the PermissionRequest hook chain and the interactive broker.
//
// The old path serially awaited the hook
// chain after emitPermissionRequested, and the broker's answer deferred registered only after the hooks returned. While a synchronous hook (a bridge program that forwards the permission request to an external UI and
// blocks awaiting an external click) was suspended, the confirmation window was already visible to the user, but every click was
// discarded by resolveInteraction as "miss means idempotent success" - the confirmation window died permanently, the turn hung permanently.
// The fix: both responders start concurrently, the first to arrive wins, the loser aborts at once and is not awaited.
import type { PermissionBrokerResult } from "@spark/contracts";
import { linkAbortSignal } from "./timeout.js";

export interface PermissionResponderRaceInput {
  /**
   * The hook-chain responder. Resolving `undefined` means no decision (withdraws, leaving the broker waiting alone);
   * throwing is likewise treated as withdrawal and calls back {@link PermissionResponderRaceInput.onHookFailure} -
   * an auxiliary responder's infrastructure fault must not make the refusal decision for the user.
   */
  runHooks: (signal: AbortSignal) => Promise<PermissionBrokerResult | undefined>;
  /**
   * The broker responder. The answer channel (v4 interaction deferred / TUI approval queue) must be established synchronously within this
   * function call - the precondition of the confirmation window's "visible means answerable", guaranteed by the standing broker contract.
   * Refusals (timeout, cancel, fail-closed) rethrow as-is when the hook did not win; the error shape matches the old serial path.
   */
  requestBroker: (
    signal: AbortSignal,
    claimResponse: () => boolean,
  ) => Promise<PermissionBrokerResult>;
  /** The outer turn's cancel signal: aborts both sides, after which the broker's refusal rethrows per the previous item. */
  signal?: AbortSignal;
  /** Called back when the hook chain throws and the race has not settled (the caller logs a warn). */
  onHookFailure?: (error: unknown) => void;
}

export interface PermissionResponderRaceOutcome {
  result: PermissionBrokerResult;
  source: "hook" | "broker";
}

export async function racePermissionResponders(
  input: PermissionResponderRaceInput,
): Promise<PermissionResponderRaceOutcome> {
  const hookController = new AbortController();
  const brokerController = new AbortController();
  const unlinkHook = linkAbortSignal(input.signal, hookController);
  const unlinkBroker = linkAbortSignal(input.signal, brokerController);

  let settled = false;
  let brokerClaimed = false;
  try {
    return await new Promise<PermissionResponderRaceOutcome>((resolve, reject) => {
      const settle = (action: () => void, abortLoser: AbortController) => {
        if (settled) return;
        settled = true;
        action();
        // Settle the result first, then abort the loser: the loser's teardown (subprocess kill, reverse RPC cancel) must never
        // block the winner in return - what hangs would be the loser itself.
        abortLoser.abort();
      };

      // The broker starts first: requestPermission synchronously registers the answer deferred inside, guaranteeing that the moment the confirmation window is visible
      // a user click has a home, leaving the hook no exclusive window.
      input
        .requestBroker(brokerController.signal, () => {
          if (settled || brokerController.signal.aborted) return false;
          brokerClaimed = true;
          hookController.abort();
          return true;
        })
        .then(
          (result) => settle(() => resolve({ result, source: "broker" }), hookController),
          (error) => {
            // After the hook wins, our own abort of the broker produces a refusal that is our own cancellation - swallowed;
            // a refusal while the race has not settled (timeout / outer cancel / fail-closed) is a real error, rethrown as-is.
            settle(() => reject(error), hookController);
          },
        );

      input.runHooks(hookController.signal).then(
        (decision) => {
          // No decision = withdrawal: the race state does not migrate, the broker keeps waiting alone.
          if (decision === undefined || brokerClaimed) return;
          settle(() => resolve({ result: decision, source: "hook" }), brokerController);
        },
        (error) => {
          if (settled) return;
          input.onHookFailure?.(error);
        },
      );
    });
  } finally {
    unlinkHook();
    unlinkBroker();
  }
}
