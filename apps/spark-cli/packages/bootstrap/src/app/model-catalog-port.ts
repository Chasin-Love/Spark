// ============================================================
// The host implementation of ModelCatalogPort: Provider Registry -> the model catalog the tool layer can see
// ============================================================
// The port contract is in contracts/src/interfaces/model-catalog.port.ts. It exists for exactly one reason:
// the `subagent_model` of `CreateWorkflow` / `AmendWorkflow` must resolve the model name the user said into a
// workflow-run sub-agent selection, while core cannot see the provider registry. This module hands over "which models exist", a host
// fact; the resolution itself stays in the core pure functions.
//
// It and `listRegistryBackedModels` in provider-registry-selection.ts are **two faces of the same registry**:
// that side produces the GUI picker `SparkModelOption` (with label / maxOutputTokens / format attributes); this side produces
// the narrow entries the tool layer wants. Deliberately not sharing one projection function - the two faces field sets and presence rules are independent, and forcing a merge would only
// let a change made for the picker quietly change the model-resolution criterion. What they share is **the default-tier rule** (see below).

import type { ModelCatalogEntry, ModelCatalogPort } from "@spark/contracts";
import type { ModelSelection } from "@spark/shared/model-selection";
import type { ProviderRegistryModelSource } from "./provider-registry-model-runtime.js";

interface ModelCatalogPortDeps {
  /** The process Provider Registry. **The whole object** is stored, never a snapshot taken by one `getView()` here. */
  registry: ProviderRegistryModelSource;
  /**
   * The session **current** model selection (`runtime.getSessionModelSelection()`). Like the registry, a function,
   * not a value: `current` is the fact at the moment of each listing, and the user can switch the main model between two tool calls.
   */
  currentSelection: () => ModelSelection | undefined;
}

/**
 * Build a {@link ModelCatalogPort}.
 *
 * **`listModels()` reads `registry.getView()` fresh on every call**, never cached - this is not a performance tradeoff but
 * the direct lesson of a stale provider registry: a sub-agent held onto the
 * provider adapter from the moment the parent session was constructed, and after the user changed providers midway, the sub-agent kept sending requests
 * to a config that no longer existed. A construction-time frozen catalog would have `subagent_model` resolution pick a model deleted by then, and
 * the failure would not blow up until the sub-agent first opened its mouth - far from the moment the user pressed confirm. The view itself is an in-memory object;
 * re-reading it is not I/O.
 */
export function createModelCatalogPort(deps: ModelCatalogPortDeps): ModelCatalogPort {
  return {
    listModels(): ModelCatalogEntry[] {
      // This one line is the entire implementation of the discipline above. Any "optimization" hoisting it out of the closure re-enacts the same problem.
      const view = deps.registry.getView();
      const current = deps.currentSelection();
      return view.providers.flatMap((provider) =>
        provider.models.map((model): ModelCatalogEntry => {
          const reasoning = model.config.optionSpecs.reasoningLevel;
          // The tier table is **copied**, not handed out as-is: the registry values are part of a readonly view,
          // and the port contract gives an ordinary readable array, so the caller gets a copy that does not move with the registry.
          const reasoningLevels = [...reasoning.values];
          // The default tier = the last tier, same as `toModelOption` in provider-registry-selection.ts
          // (the GUI picker `reasoning.defaultLevel`) **the same rule**. Were the two places to give different defaults,
          // a skew like "the picker defaults to high while an untiered `subagent_model` defaults to low" would appear - one only a user
          // would ever notice. A model without tiers leaves the whole field absent (empty array + no default).
          const defaultReasoningLevel = reasoning.values.at(-1);
          const contextWindow = model.config.properties.contextWindow;
          // `providerName` is `string | null | undefined` in the registry (config-service.ts normalizes the empty string
          // to `null`), while the port contract has `string | undefined`. The three kinds of "no name" are merged into
          // **one** answer here: the key is absent. Never pass a `null` or an empty string through - it would print verbatim into that ListModels
          // line, while the read side wants "fall back to providerId when no name was ever given".
          const providerLabel = provider.providerName?.trim();
          return {
            providerId: provider.providerId,
            modelId: model.modelId,
            // The provider human-readable name; absent when none was ever given (the read side falls back to providerId), not backstopped into
            // providerId here - that would erase "was a name ever given" from the port.
            ...(providerLabel ? { providerLabel } : {}),
            reasoningLevels,
            ...(defaultReasoningLevel === undefined ? {} : { defaultReasoningLevel }),
            ...(contextWindow === undefined ? {} : { contextWindow }),
            // Two identity segments equal means the current selection; options are not part of identity (the same criterion as the pin
            // comparison in workflow-actor-model.ts). At most one row of the whole table is true.
            current:
              current !== undefined &&
              current.providerId === provider.providerId &&
              current.modelId === model.modelId,
            // `disabledReason` is deliberately **always absent**: this host has no source of that fact today. The GUI model list
            // walks the same registry (listRegistryBackedModels -> toModelOption), and that road never writes this
            // field either; `registry.validateSelection()` is no source either - every entry we enumerate comes from the registry
            // view itself and passes validation by construction. The only place in the repo that produces a disabledReason is
            // the desktop legacy-config migration in packages/services, which cannot reach this registry. When a real
            // "configured but unusable" criterion arrives one day (missing key, policy-disabled), add it here; the port contract needs no change.
          };
        }),
      );
    },
  };
}
