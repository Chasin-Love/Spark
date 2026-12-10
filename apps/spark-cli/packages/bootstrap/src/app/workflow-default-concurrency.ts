// ============================================================
// The workflow default concurrency: the only implementation of the CPU-derived value
// ============================================================
// docs/dynamic-workflow/concurrency.md「Two bounds on a run」：`max(4, min(16, availableParallelism() − 2))`
// It is the **default concurrency** D - the ceiling of a run without `max_concurrency`, the starting point and
// idle-reset landing of every process-level governor provider bucket, and the concurrency of the legacy `Workflow` tool and snippets. It is a starting point, **not** a cap: a user-given
// `max_concurrency` is honored above or below alike, and a bucket auto-grows only up to 2D (beyond that only with in-flight run ceilings).
//
// This number used to be called the "ceiling", and a run own bound was clamped under it; user feedback: small machines / small remotes got only two sub-agents,
// while the sub-agents wait on the remote provider, not local cores - so the cap semantics went away and the floor rose from 1 to 4.
// The formula copied in several places would drift separately, so it converged into this one function.

import { availableParallelism as osAvailableParallelism } from "node:os";

/** The hard top of the default concurrency (following the legacy concurrency formula). Governs only the default value, not the user-given bound. */
export const WORKFLOW_DEFAULT_CONCURRENCY_MAX = 16;
/** The floor: on few-core machines and small remotes, `cores - 2` leaves only one or two, while sub-agent bottlenecks are not local cores. */
const WORKFLOW_DEFAULT_CONCURRENCY_FLOOR = 4;
/** The cores reserved for the main agent and the host process. */
const RESERVED_PARALLELISM = 2;
/**
 * The governor-bucket auto-growth multiple: with no in-flight run asking for more, the cap climbs by probing to at most `2 * D`
 * （docs/dynamic-workflow/concurrency.md「The governor」）。
 */
export const WORKFLOW_CONCURRENCY_AUTO_GROWTH_FACTOR = 2;

/**
 * The CPU-derived default concurrency. `availableParallelism` is injectable, so tests can pin the core count (the floor/hard-top cases).
 */
export function resolveWorkflowDefaultConcurrency(
  availableParallelism: () => number = osAvailableParallelism,
): number {
  return Math.max(
    WORKFLOW_DEFAULT_CONCURRENCY_FLOOR,
    Math.min(WORKFLOW_DEFAULT_CONCURRENCY_MAX, availableParallelism() - RESERVED_PARALLELISM),
  );
}

/**
 * The requested concurrency ceiling -> this-run actually effective ceiling (docs/dynamic-workflow/concurrency.md "Two bounds on a run").
 *
 * **No upper cap**: above and below the default are honored alike - the user wants 40, they get 40; what the provider can bear is the governor
 * business. Absent / non-finite reads as "no bound of its own" = the default concurrency; non-integers floor ("3.7 asks in flight" has no
 * meaning, while ceiling would quietly pass the number the user said); floor 1.
 *
 * Setting the ceiling at submission and retuning midway **must** walk the same rule (or the same `max_concurrency` would land
 * as two numbers by two roads), and those two roads live in the run service and retune modules, so it lives here.
 */
export function normalizeRunConcurrency(
  requested: number | undefined,
  defaultConcurrency: number,
): number {
  if (requested === undefined || !Number.isFinite(requested)) return defaultConcurrency;
  return Math.max(1, Math.floor(requested));
}
