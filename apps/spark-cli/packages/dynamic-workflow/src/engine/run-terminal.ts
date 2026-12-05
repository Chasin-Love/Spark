// ============================================================
// The structured details of run terminal states
// ============================================================
// Split out of types.ts (that file hit the 400-line lint gate): the details of the `ProviderStop` error code and the payload of the run-level stall observation
// event. The vocabulary (RunStatus / RunStopReason / WorkflowErrorCode) stays in types.ts; only the
// "details" live here - they join no union type, so splitting them away does not affect exhaustive consumers.

/**
 * The structured details of `ProviderStop`: notifications and
 * GetWorkflowRun pick their copy from it, never reverse-parsing the message. `reason` is a contracts
 * `ModelFailureReason` value (`auth_failed` / `invalid_request` / `rate_limited`, etc.), kept as string because a pure package does not import
 * contracts; `kind` is the judgment key of the policy table (auth / unconfigured / model-unavailable / invalid-request /
 * quota / fallback), used instead of reason when reading the copy table.
 */
export interface ProviderStopDetails {
  kind: "auth" | "not_configured" | "model_unavailable" | "invalid_request" | "quota" | "other";
  reason: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  providerCode?: string;
  /** The subagent that triggered the stop (`refToString(instance)`) and its name / birth phase (carried when present). */
  subagent?: string;
  subagentName?: string;
  phase?: string;
  /** The provider original text, verbatim (bounded, truncated by the driver). */
  rawMessage?: string;
  /** Quota class: the reset moment the provider gave (epoch ms), present only when parseable. */
  resetAt?: number;
}

/**
 * A run-level stall: the driver observed this run going
 * `sinceMs` milliseconds without one successful model request, with at least one retry scheduled meanwhile. A pure observation event; the engine only
 * `record()`s it; the core emits one mid-run notification from it. `reason` is the majority retry reason of the period (a `ModelRetryReason`
 * value, an open string), `cap` the current cap of that provider bucket.
 */
export interface RunStallInfo {
  sinceMs: number;
  reason?: string;
  cap?: number;
}
