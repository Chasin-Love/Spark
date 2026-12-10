import { isThisComputerOrOllamaUrl } from "@spark/shared";

import {
  validateModelSelectionOptions,
  type ModelSelection,
  type ProviderRegistryView,
} from "./registry.js";

export type InitialModelSelectionResolution =
  | {
      readonly source: "configured-default" | "registry-fallback";
      readonly selection: ModelSelection;
    }
  | { readonly source: "none" };

interface ModelSelectionCompletionView {
  readonly providers: readonly {
    readonly providerId: string;
    readonly config?: {
      readonly api?: { readonly baseUrl?: string };
    };
    readonly models: readonly {
      readonly modelId: string;
      readonly config: {
        readonly optionSpecs: {
          readonly reasoningLevel: { readonly values: readonly string[] };
        };
      };
    }[];
  }[];
}

export function resolveInitialModelSelection(input: {
  readonly configuredDefault?: ModelSelection;
  readonly registry: ProviderRegistryView;
}): InitialModelSelectionResolution {
  // Here we only build the Host's initial recommendation, without resolving existing session intent. A stale default is a disposable preference;
  // keep recommending in Registry order, and never misapply the "leave historical selections empty" rule to new-draft initialization.
  if (input.configuredDefault) {
    if (isSelectable(input.registry, input.configuredDefault)) {
      return {
        source: "configured-default",
        selection: freezeSelection(input.configuredDefault),
      };
    }
    // A default saved without a reasoning level (for example by "login <provider> --model X") still
    // names a real model: keep that choice and fill in the level, instead of silently picking the
    // first model in the registry. A level that is set but wrong stays discardable.
    if (!input.configuredDefault.options?.reasoningLevel) {
      const completed = completeNewModelSelection(input.registry, input.configuredDefault);
      if (completed && isSelectable(input.registry, completed)) {
        return { source: "configured-default", selection: freezeSelection(completed) };
      }
    }
  }

  // Only for a brand-new draft's Host initial recommendation; a historically unbound state must not enter this initialization branch.
  // Spark neutrality: no vendor is the favoured first pick. A local provider (for example Ollama)
  // comes first, then the other providers in the user's order. The Z.ai and BigModel plan
  // providers are never auto-picked; the user can still choose them in the picker.
  for (const provider of orderForFallback(input.registry.providers)) {
    if (provider.config.visibility === "hidden") continue;
    for (const model of provider.models) {
      const selection = completeNewModelSelection(input.registry, {
        providerId: provider.providerId,
        modelId: model.modelId,
      });
      if (selection) return { source: "registry-fallback", selection: freezeSelection(selection) };
    }
  }
  return { source: "none" };
}

/** Builds the top tier only when the user actively picks a model or on brand-new initialization; never for restoring/re-resolving an existing selection. */
export function completeNewModelSelection(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
): ModelSelection | undefined {
  const provider = registry.providers.find(
    (candidate) => candidate.providerId === selection.providerId,
  );
  const model = provider?.models.find((candidate) => candidate.modelId === selection.modelId);
  // Spark item 17: values run from weakest to strongest. A local server (Ollama on this computer) pays for
  // hidden thinking with 20-60 s before the first visible token on CPU, so a local model starts at the
  // weakest tier; the user can still raise it in the reasoning picker at any time.
  const reasoningLevel = isThisComputerOrOllamaUrl(provider?.config?.api?.baseUrl)
    ? model?.config.optionSpecs.reasoningLevel.values[0]
    : model?.config.optionSpecs.reasoningLevel.values.at(-1);
  if (!reasoningLevel) return undefined;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: { reasoningLevel },
  };
}

/**
 * Normalizes a Selection about to be submitted.
 * When the existing selection is missing or invalid, keep only the model identity and wait for the user to pick a tier; active model picks go through completion instead.
 * Every execution entry must re-confirm the Selection is complete after this; never silently fill in a tier.
 */
export function normalizeModelSelection(
  registry: ModelSelectionCompletionView,
  selection: ModelSelection,
): ModelSelection | undefined {
  const model = registry.providers
    .find((provider) => provider.providerId === selection.providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) return undefined;
  const values = model.config.optionSpecs.reasoningLevel.values;
  const reasoningLevel = selection.options?.reasoningLevel;
  if (reasoningLevel !== undefined && values.includes(reasoningLevel)) return selection;
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
  };
}

function isSelectable(registry: ProviderRegistryView, selection: ModelSelection): boolean {
  const provider = registry.providers.find(
    (candidate) => candidate.providerId === selection.providerId,
  );
  if (provider?.config.visibility === "hidden") return false;
  const model = provider?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!model) return false;
  return validateModelSelectionOptions(model, selection).ok;
}

function freezeSelection(selection: ModelSelection): ModelSelection {
  return Object.freeze({
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(selection.options ? { options: Object.freeze({ ...selection.options }) } : {}),
  });
}

const VENDOR_FAMILY_GROUPS = new Set(["zai-family", "bigmodel-family"]);

function isLocalProvider(provider: ProviderRegistryView["providers"][number]): boolean {
  const baseUrl = (provider.config as { api?: { baseUrl?: string } }).api?.baseUrl;
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

export function orderForFallback<T extends ProviderRegistryView["providers"][number]>(
  providers: readonly T[],
): T[] {
  const usable = providers.filter(
    (provider) => !VENDOR_FAMILY_GROUPS.has(String((provider.config as { group?: string }).group)),
  );
  return [...usable.filter(isLocalProvider), ...usable.filter((p) => !isLocalProvider(p))];
}
