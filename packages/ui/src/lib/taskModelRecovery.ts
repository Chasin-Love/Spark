import type { SparkConfigOption, SparkTaskMeta } from "@spark/shared";
import { getSparkAgentModeSelectOptions } from "@spark/shared";
import {
  decodeCustomModelValue,
  encodeCustomModelValue,
} from "@/lib/sparkCustomModelValue.js";

function parseProviderQualifiedModel(
  model: string,
): { providerId: string; modelName: string } | null {
  const normalizedModel = model.trim();
  const separatorIndex = normalizedModel.indexOf("/");
  if (separatorIndex <= 0 || separatorIndex >= normalizedModel.length - 1) {
    return null;
  }

  const providerId = normalizedModel.slice(0, separatorIndex).trim();
  const modelName = normalizedModel.slice(separatorIndex + 1).trim();
  if (!providerId || !modelName) {
    return null;
  }

  return { providerId, modelName };
}

function isSyntheticModelPlaceholder(model: string): boolean {
  return model.trim().toLocaleLowerCase() === "<synthetic>";
}

export function resolveGlmRecoveredTaskModelValue(
  taskModel: string | undefined,
): string | null {
  const normalizedTaskModel = taskModel?.trim();
  if (!normalizedTaskModel || isSyntheticModelPlaceholder(normalizedTaskModel)) {
    return null;
  }

  const customModel = decodeCustomModelValue(normalizedTaskModel);
  if (customModel?.providerId && customModel.modelName) {
    return normalizedTaskModel;
  }

  const providerQualifiedModel = parseProviderQualifiedModel(normalizedTaskModel);
  if (providerQualifiedModel) {
    return encodeCustomModelValue(
      providerQualifiedModel.providerId,
      providerQualifiedModel.modelName,
    );
  }

  return normalizedTaskModel;
}

export function resolveRecoveredTaskModelValue(
  taskMeta: Pick<SparkTaskMeta, "provider" | "model">,
): string | null {
  const normalizedTaskModel = taskMeta.model?.trim();
  if (!normalizedTaskModel || isSyntheticModelPlaceholder(normalizedTaskModel)) {
    return null;
  }

  if (taskMeta.provider === "glm") {
    return resolveGlmRecoveredTaskModelValue(normalizedTaskModel);
  }

  return normalizedTaskModel;
}

function resolveModelOptionName(modelValue: string): string {
  const customModel = decodeCustomModelValue(modelValue);
  const providerQualifiedModel = parseProviderQualifiedModel(modelValue);
  return customModel?.modelName?.trim() || providerQualifiedModel?.modelName || modelValue;
}

function ensureModelOptionValue(
  option: SparkConfigOption,
  modelValue: string,
): SparkConfigOption {
  const options = option.options ?? [];
  const hasOption = options.some((candidate) => candidate.value === modelValue);
  if (hasOption && option.currentValue === modelValue) {
    return option;
  }

  return {
    ...option,
    currentValue: modelValue,
    options: hasOption
      ? options
      : [
          ...options,
          {
            name: resolveModelOptionName(modelValue),
            value: modelValue,
          },
        ],
  };
}

function createRecoveredModelOption(modelValue: string): SparkConfigOption {
  return {
    category: "model",
    currentValue: modelValue,
    id: "model",
    name: "Model",
    options: [
      {
        name: resolveModelOptionName(modelValue),
        value: modelValue,
      },
    ],
    type: "select",
  };
}

function createRecoveredModeOption(modeValue: string): SparkConfigOption {
  return {
    category: "mode",
    currentValue: modeValue,
    id: "mode",
    name: "Mode",
    options: getSparkAgentModeSelectOptions(),
    type: "select",
  };
}

function createRecoveredThoughtLevelOption(thoughtLevel: string): SparkConfigOption {
  return {
    category: "thought_level",
    currentValue: thoughtLevel,
    id: "thought_level",
    name: "Effort",
    options: [
      {
        name: thoughtLevel,
        value: thoughtLevel,
      },
    ],
    type: "select",
  };
}

function ensureSelectOptionCurrentValue(
  option: SparkConfigOption,
  value: string,
): SparkConfigOption {
  const options = option.options ?? [];
  const hasOption = options.some((candidate) => candidate.value === value);
  if (hasOption && option.currentValue === value) {
    return option;
  }

  return {
    ...option,
    currentValue: value,
    options: hasOption
      ? options
      : [
          ...options,
          {
            name: value,
            value,
          },
        ],
  };
}

export function mergeRecoveredTaskModelConfigOptions({
  taskMeta,
  configOptions,
}: {
  taskMeta: Pick<SparkTaskMeta, "provider" | "model">;
  configOptions: readonly SparkConfigOption[];
}): SparkConfigOption[] | null {
  const recoveredModelValue = resolveRecoveredTaskModelValue(taskMeta);
  if (!recoveredModelValue) {
    return null;
  }

  let hasModelOption = false;
  let changed = false;
  const nextConfigOptions = configOptions.map((option) => {
    if (option.category !== "model" || option.type !== "select") {
      return option;
    }

    hasModelOption = true;
    const nextOption = ensureModelOptionValue(option, recoveredModelValue);
    changed = changed || nextOption !== option;
    return nextOption;
  });

  if (!hasModelOption) {
    // When restoring a historical task, resume/config_option_update may come later than the first-frame render.
    // Clearing only the previous task's config would make the toolbar briefly fall back to "Select model"; here task.meta.model is used
    // to synthesize a minimal model item, stably showing the persisted model first, and the real configOptions override it when they return.
    return [createRecoveredModelOption(recoveredModelValue), ...nextConfigOptions];
  }

  // When restoring an old session, task.meta.model may already have been written back to the task config.
  // If a new array were still returned here when nothing changed, the caller would repeatedly setTaskConfigOptions, triggering each other with the toolbar restore effect.
  return changed ? nextConfigOptions : null;
}

export function resolveTaskRestorePreloadConfigOptions({
  taskMeta,
  cachedTaskConfigOptions,
}: {
  taskMeta: Pick<SparkTaskMeta, "provider" | "model"> &
    Partial<Pick<SparkTaskMeta, "mode" | "thoughtLevel">>;
  cachedTaskConfigOptions?: readonly SparkConfigOption[];
}): SparkConfigOption[] {
  let cachedOptions = [...(cachedTaskConfigOptions ?? [])];
  const recoveredOptions = mergeRecoveredTaskModelConfigOptions({
    taskMeta,
    configOptions: cachedOptions,
  });

  if (recoveredOptions) {
    cachedOptions = recoveredOptions;
  }

  const mode = taskMeta.mode?.trim();
  if (mode) {
    let hasModeOption = false;
    cachedOptions = cachedOptions.map((option) => {
      if (option.category !== "mode" || option.type !== "select") {
        return option;
      }
      hasModeOption = true;
      return ensureSelectOptionCurrentValue(option, mode);
    });
    // Spark: every provider gets its saved mode restored on reopen. Only the built-in provider
    // gets a synthesized option; other providers' pickers come from their own live settings.
    if (!hasModeOption && taskMeta.provider === "glm") {
      // For a task fired by a scheduled job, before the real settings return the composer can get only the task meta.
      // A minimal mode option is synthesized from meta here, so the permission entry does not briefly show the workspace default.
      cachedOptions = [createRecoveredModeOption(mode), ...cachedOptions];
    }
  }

  const thoughtLevel = taskMeta.thoughtLevel?.trim();
  if (thoughtLevel) {
    let hasThoughtOption = false;
    cachedOptions = cachedOptions.map((option) => {
      if (option.category !== "thought_level" || option.type !== "select") {
        return option;
      }
      hasThoughtOption = true;
      return ensureSelectOptionCurrentValue(option, thoughtLevel);
    });
    if (!hasThoughtOption && taskMeta.provider === "glm") {
      // Like mode, the automation task-local thoughtLevel needs to be echoed from the task meta first;
      // later session settings will fill in the full thought options supported by that model.
      cachedOptions = [...cachedOptions, createRecoveredThoughtLevelOption(thoughtLevel)];
    }
  }

  // When a historical task has already been opened, taskConfigOptionsByTaskId holds the full
  // model/mode/thought_level. If it were cleared during recovery merely because task.meta.model is missing,
  // the toolbar would first hide mode/thought and show them again after the new snapshot returns; the task-level cache is kept here,
  // and only when the truly new settings lack an item does setTaskConfigOptions override it and hide it.
  return cachedOptions;
}

export function mergeGlmRecoveredTaskModelConfigOptions({
  taskMeta,
  configOptions,
}: {
  taskMeta: Pick<SparkTaskMeta, "provider" | "model">;
  configOptions: readonly SparkConfigOption[];
}): SparkConfigOption[] | null {
  if (taskMeta.provider !== "glm") {
    return null;
  }

  return mergeRecoveredTaskModelConfigOptions({ taskMeta, configOptions });
}
