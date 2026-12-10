import type { SparkApp } from "../app/types.js";

const modelConfigMutationTails = new WeakMap<SparkApp, Promise<void>>();

/**
 * One session App has only one serialization critical section for model config.
 *
 * The provider registry fallback and the user `switchModelConfig` used to call
 * `setModel` directly each, so the two async chains could interleave into "the later-started catalog fallback overwriting the user choice", and the event order would also disagree with the
 * runtime final value. Here all model/thought changes serialize by App identity; a failure only ends this
 * operation, polluting no later tail. The WeakMap does not extend the session lifecycle.
 */
export async function runSessionModelConfigMutation<T>(
  app: SparkApp,
  operation: () => Promise<T>,
): Promise<T> {
  const previousTail = modelConfigMutationTails.get(app) ?? Promise.resolve();
  const currentOperation = previousTail.catch(() => undefined).then(operation);
  const currentTail = currentOperation.then(
    () => undefined,
    () => undefined,
  );
  modelConfigMutationTails.set(app, currentTail);
  try {
    return await currentOperation;
  } finally {
    if (modelConfigMutationTails.get(app) === currentTail) {
      modelConfigMutationTails.delete(app);
    }
  }
}
