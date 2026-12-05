import { ModelRetryBudget } from "@spark/contracts";
import type { ResolvedAiSdkModelRetryOptions } from "./retry-policy.js";

/**
 * Retry budget band judgment.
 *
 * "Unlimited" relaxes ONLY the give-up conditions for transient failures: the runner's attempt loop and the "may I retry" gate after failure;
 * the backoff curve (2s->60s, jitter, Retry-After priority), \`isRetryableFailure\` classification,
 * no-retry-after-\`emittedRetryBoundaryEvent\`, empty-completion retry, and the compact path are all untouched.
 *
 * "Single attempt" only converges this request's \`maxAttempts\` to 1: both runner gates and the empty-completion retry read
 * the same \`retry.maxAttempts\`, so a transient failure throws on the first try; the extra attempts of auth refresh / signature fix do not consume budget, semantics unchanged.
 */

/** The sentinel meaning "unlimited" for \`maxAttempts\` in status events (Infinity is not serializable, 0 occupies no legal count).*/
export const UNBOUNDED_RETRY_MAX_ATTEMPTS = 0;
/** Total attempts allowed for this request under a \`single-attempt\` budget (including the first).*/
export const SINGLE_ATTEMPT_MAX_ATTEMPTS = 1;

export function isUnboundedRetryBudget(budget: ModelRetryBudget | undefined): boolean {
  return budget === ModelRetryBudget.Unbounded;
}

export function isSingleAttemptRetryBudget(budget: ModelRetryBudget | undefined): boolean {
  return budget === ModelRetryBudget.SingleAttempt;
}

/**
 * Resolves the retry options actually in effect for this request by budget band. The runner entry goes through here uniformly, avoiding band-specific
 * special-casing in four places: the attempt loop, the failure gate, empty completion, and status events.
 */
export function resolveRetryOptionsForBudget(
  retry: ResolvedAiSdkModelRetryOptions,
  budget: ModelRetryBudget | undefined,
): ResolvedAiSdkModelRetryOptions {
  return isSingleAttemptRetryBudget(budget)
    ? { ...retry, maxAttempts: SINGLE_ATTEMPT_MAX_ATTEMPTS }
    : retry;
}

/** After a failure, is one more try allowed (equivalent to the existing \`retryBudgetAttempt < maxAttempts\`, always true when unbounded).*/
export function retryBudgetAllows(
  budget: ModelRetryBudget | undefined,
  retryBudgetAttempt: number,
  maxAttempts: number,
): boolean {
  return isUnboundedRetryBudget(budget) || retryBudgetAttempt < maxAttempts;
}

/** The attempt loop's continue condition (equivalent to the existing \`attempt <= loopMaxAttempts\`, always true when unbounded).*/
export function retryAttemptLoopContinues(
  budget: ModelRetryBudget | undefined,
  attempt: number,
  loopMaxAttempts: number,
): boolean {
  return isUnboundedRetryBudget(budget) || attempt <= loopMaxAttempts;
}

/** The maxAttempts written into status events / logs: sentinel 0 when unbounded.*/
export function retryBudgetMaxAttempts(
  budget: ModelRetryBudget | undefined,
  maxAttempts: number,
): number {
  return isUnboundedRetryBudget(budget) ? UNBOUNDED_RETRY_MAX_ATTEMPTS : maxAttempts;
}
