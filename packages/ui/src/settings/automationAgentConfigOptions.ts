import {
  getSparkAgentModeSelectOptions,
  type ModelSelection,
  type SparkConfigOption,
  type SparkProvider,
} from "@spark/shared";
import type { ModelSelectionView } from "@spark/services";
import type { ModelSelectGroup, ModelSelectGroupItem } from "@/ModelConfigSelect.js";
import {
  buildRegistryModelSelectGroups,
  type ModelProviderGroupLabelOptions,
} from "@/lib/modelSelectionGroups.js";
import { decodeCustomModelValue, encodeCustomModelValue } from "@/lib/sparkCustomModelValue.js";
import { resolveV4ModelTriggerLabel } from "@/v4/composer/modelTriggerDisplay.js";

// The scheduled-task form must be a purely local draft, and must not borrow the workspace default config write API to get options;
// otherwise merely opening or canceling an edit would change the run config of the current project and the draft session.

/** Default permission mode: Ask before changes. */
export const AUTOMATION_DEFAULT_MODE = "build";

/** A new task must pin the target Host's preferredSelection to a concrete model, rather than saving a virtual "default model". */
export function resolveAutomationPreferredModelValue(
  view: Pick<ModelSelectionView, "preferredSelection">,
): string | null {
  const preferred = view.preferredSelection;
  return preferred ? encodeCustomModelValue(preferred.providerId, preferred.modelId) : null;
}

export function buildAutomationModelSelectGroups(params: {
  selectedProvider: SparkProvider;
  labels: ModelProviderGroupLabelOptions;
  registrySelectionView: ModelSelectionView;
}): ModelSelectGroup[] {
  return buildRegistryModelSelectGroups(
    params.selectedProvider,
    params.registrySelectionView,
    params.labels,
  );
}

export function buildAutomationModeOption(currentValue: string): SparkConfigOption {
  return {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue,
    options: getSparkAgentModeSelectOptions(),
  };
}

function findDirectModelItem(
  modelGroups: readonly ModelSelectGroup[],
  modelValue: string,
): ModelSelectGroupItem | null {
  for (const group of modelGroups) {
    const item = group.items.find((candidate) => candidate.value === modelValue);
    if (item) return item;
  }
  return null;
}

export function resolveAutomationModelItem(
  modelGroups: readonly ModelSelectGroup[],
  modelValue: string,
): ModelSelectGroupItem | null {
  const direct = findDirectModelItem(modelGroups, modelValue);
  if (direct) return direct;

  const separator = modelValue.indexOf("/");
  const qualifiedProviderId = separator > 0 ? modelValue.slice(0, separator) : null;
  const qualifiedModelId = separator > 0 ? modelValue.slice(separator + 1) : modelValue;
  const modelMatches = modelGroups.flatMap((group) =>
    group.items.filter((item) => {
      const decoded = decodeCustomModelValue(item.value);
      return decoded?.modelName === qualifiedModelId;
    }),
  );
  if (qualifiedProviderId) {
    const providerMatches = modelMatches.filter(
      (item) => decodeCustomModelValue(item.value)?.providerId === qualifiedProviderId,
    );
    if (providerMatches.length === 1) return providerMatches[0] ?? null;
  }
  // A historical automation may have saved only a bare model name; when same-named models span providers, the source must not be guessed.
  // The workspace runtime may also return wrapped values such as forge-openai-compatible/model, and when the provider does not match,
  // the menu item may be backfilled only if the model name is globally unique, to avoid the default model losing its corresponding think metadata.
  return modelMatches.length === 1 ? (modelMatches[0] ?? null) : null;
}

export function resolveAutomationModelTriggerLabel(params: {
  modelGroups: readonly ModelSelectGroup[];
  modelSelectionView?: ModelSelectionView | null;
  modelValue: string;
  fallbackLabel: string;
}): string {
  const selectedItem = resolveAutomationModelItem(params.modelGroups, params.modelValue);
  if (!selectedItem) {
    const decodedModel = decodeCustomModelValue(params.modelValue);
    if (decodedModel?.modelName) {
      // Only the display layer keeps the historical model name; the model is not backfilled into the current candidate list, and save or dispatch logic is unchanged.
      return decodedModel.modelName;
    }

    const separator = params.modelValue.indexOf("/");
    return separator > 0
      ? params.modelValue.slice(separator + 1)
      : params.modelValue.trim() || params.fallbackLabel;
  }

  const selectedModel = decodeCustomModelValue(selectedItem.value);
  const providerId = selectedModel?.providerId;
  const providerName =
    params.modelSelectionView?.providers.find((provider) => provider.providerId === providerId)
      ?.providerName ?? undefined;

  // Automations used to truncate the provider/model protocol value on its own, showing only the last-level model name,
  // making the identity text of the same model inconsistent between the session side and the scheduled-task side. Here the session-side rule is reused directly,
  // while keeping the unified trimming semantics for built-in families and invalid values.
  return resolveV4ModelTriggerLabel({
    modelGroups: params.modelGroups,
    normalizedValue: selectedItem.value,
    fallbackLabel: params.fallbackLabel,
    providerId,
    providerName,
  });
}

export function buildAutomationThoughtLevelOption(
  runtimeOption: SparkConfigOption | undefined,
  currentValue: string,
): SparkConfigOption | null {
  const options = runtimeOption?.options ?? [];
  if (options.length === 0) return null;
  const validCurrentValue = options.some((option) => option.value === currentValue);
  // Reason: a candidate refresh is not a user choice, and must not change an invalid level to the default/highest level and save it.
  const resolvedValue = validCurrentValue ? currentValue : "";

  return {
    id: "thought_level",
    name: runtimeOption?.name ?? "Effort",
    category: "thought_level",
    type: "select",
    currentValue: resolvedValue,
    options: options.map((option) => ({ ...option })),
  };
}

/**
 * When updating an existing scheduled task, null must be used to explicitly clear the old value of a target model that does not support Think;
 * undefined means "do not modify" in the update protocol, and would leave the source model's level residue in the next dispatch.
 */
export function resolveAutomationThoughtLevelUpdate(params: {
  editing: boolean;
  explicitlyChanged: boolean;
  modelChanged: boolean;
  persistedReasoningLevel?: string;
  resolvedThoughtLevel: string;
  thoughtLevel: string;
}): string | null | undefined {
  if (params.resolvedThoughtLevel) {
    if (params.explicitlyChanged) return params.thoughtLevel;
    if (params.editing && !params.modelChanged) {
      return params.persistedReasoningLevel?.trim() || params.resolvedThoughtLevel;
    }
    return params.resolvedThoughtLevel;
  }
  return params.editing ? null : undefined;
}

/** Automation persists only the model choice; the output budget is decided by the execution chain per this request. */
export function buildAutomationModelSelection(params: {
  selected: ModelSelection;
  reasoningLevel?: string | null;
  previous?: ModelSelection;
}): ModelSelection {
  const reasoningLevel = params.reasoningLevel?.trim();
  const options = reasoningLevel ? { reasoningLevel } : {};
  return {
    providerId: params.selected.providerId,
    modelId: params.selected.modelId,
    ...(Object.keys(options).length > 0 ? { options } : {}),
  };
}
