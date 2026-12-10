// ============================================================
// Model Catalog Port - the read-only snapshot boundary of host-configured models
// ============================================================
// It exists for one reason:
// the tool layer must resolve a user-spoken model name ("GLM-5.3-Flash") into the subagent selection of a workflow run, while core
// cannot see the provider registry. The port hands the host fact "which models exist" in; the resolution itself stays in core
// (a pure function, no I/O).
//
// Deliberately **synchronous, no I/O**: the call sites are in `resolveInput` and the `ListModels` handler, and neither should
// wait on the network to list a table; the host side only reads an in-memory registry view anyway.

/** One model entry in the catalog (one provider x model combination). */
export interface ModelCatalogEntry {
  providerId: string;
  modelId: string;
  /** The human-readable name of the provider; absent when the registry does not give one (the read side falls back to `providerId`). */
  providerLabel?: string;
  /** The reasoning levels the model supports (the legal values of `$level`). A model with no levels is an **empty array**, not absent. */
  reasoningLevels: string[];
  /** The registry default level; absent when `reasoningLevels` is empty. */
  defaultReasoningLevel?: string;
  contextWindow?: number;
  /** Whether this entry is the session current selection (same provider + model). At most one row in the table is true. */
  current: boolean;
  /** The reason it cannot be selected (key unconfigured, disabled by policy, etc.); absent when selectable. */
  disabledReason?: string;
}

export interface ModelCatalogPort {
  /**
   * Lists the models selectable right now.
   *
   * **Every call must read the registry live view**, never a copy frozen at construction: providers can be
   * added, removed or edited mid-session (the lesson of the stale provider registry was a subagent clinging to
   * the adapters its parent session had at construction). A stale catalog makes resolution pick a model that no longer exists,
   * and the failure only blows up at the subagent first utterance - far past the user pressing confirm.
   */
  listModels(): ModelCatalogEntry[];
}
