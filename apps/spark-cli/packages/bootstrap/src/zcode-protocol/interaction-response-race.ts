import type {
  V4InteractionAnswer,
  V4InteractionRegistrationOptions,
} from "../zcode-protocol-v4/interaction-registry.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/**
 * Let the legacy reverse RPCs (interaction/requestPermission etc.) race the v4 resolveInteraction command:
 * whichever answer arrives first wins.
 *
 * The implementation is "await mainly on the RPC, cancel the RPC when v4 hits":
 * - Register interactionId in v4Interactions (= the business requestId, same source as the v4 projection
 *   PendingInteraction.interactionId); when the v4 answer arrives, record the answer and abort the internal
 *   controller, making requestClient reject with ProtocolRequestError(-32021).
 * - In catch, an existing v4 answer returns the mapped result (swallowing the cancel error); otherwise rethrow as-is
 *   (including cancels fired by the caller outerSignal), keeping the old path error semantics unchanged.
 * - finally uniformly unregisters and detaches the outerSignal listener; a late v4 answer is treated as a miss
 *   (the resolveInteraction handler converges idempotently).
 */
export async function raceClientRequestWithV4Interaction<T>(
  context: ZCodeProtocolAgentServerContext,
  interactionId: string,
  outerSignal: AbortSignal | undefined,
  startRequest: (signal: AbortSignal) => Promise<T>,
  mapAnswer: (answer: V4InteractionAnswer) => T,
  registrationOptions?: V4InteractionRegistrationOptions,
  onRegistered?: () => void,
): Promise<T> {
  const controller = new AbortController();
  // Each attempt waits independently for the failure notification; success is still released by the registry V4 answer.
  // Resetting a bare boolean cannot wake an already-awaiting legacy answer; reusing a one-shot notification would let a retry pass early.
  let fullAccessFailure: Promise<void> | undefined;
  let finishAnswer!: () => void;
  const answerReady = new Promise<void>((resolve) => {
    finishAnswer = resolve;
  });
  const forwardAbort = () => {
    controller.abort();
    finishAnswer();
  };
  if (outerSignal?.aborted) {
    controller.abort();
  } else {
    outerSignal?.addEventListener("abort", forwardAbort, { once: true });
  }

  // A container, not a bare value, tells "the answer is the undefined field" from "not yet answered".
  let v4Answer: { answer: V4InteractionAnswer } | undefined;
  const unregister = context.v4Interactions.register(
    interactionId,
    (answer) => {
      v4Answer = { answer };
      controller.abort();
      finishAnswer();
    },
    registrationOptions?.fullAccess
      ? {
          ...registrationOptions,
          fullAccess: async (mode) => {
            let notifyFailure!: () => void;
            const failure = new Promise<void>((resolve) => {
              notifyFailure = resolve;
            });
            fullAccessFailure = failure;
            try {
              await registrationOptions.fullAccess!(mode);
            } catch (error) {
              if (fullAccessFailure === failure) fullAccessFailure = undefined;
              notifyFailure();
              throw error;
            }
          },
        }
      : registrationOptions,
  );

  const waitForFullAccess = async () => {
    while (fullAccessFailure && !v4Answer && !outerSignal?.aborted) {
      await Promise.race([fullAccessFailure, answerReady]);
    }
  };

  try {
    onRegistered?.();
    const result = await startRequest(controller.signal);
    if (fullAccessFailure) {
      await waitForFullAccess();
      if (v4Answer) return mapAnswer(v4Answer.answer);
      outerSignal?.throwIfAborted();
    }
    return result;
  } catch (error) {
    if (fullAccessFailure) await waitForFullAccess();
    if (v4Answer) {
      return mapAnswer(v4Answer.answer);
    }
    throw error;
  } finally {
    unregister();
    outerSignal?.removeEventListener("abort", forwardAbort);
  }
}
