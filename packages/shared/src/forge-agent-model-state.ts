// ── Old protocol compatibility surface (transition period) ──────────────────────────────
// The remaining 5 exports: the old configOptions projection functions (formatModelPickerValue/normalizeAvailableSparkMode/
// getSparkAgentModeSelectOptions/getSparkAgentAvailableModes/
// sparkSessionSettingsToSparkConfigOptions; class B, end of life = wave 3).
// Consumers: the old stack such as services forgeConfigOptions/botsService and UI sparkSessionProjection.
// After the 2026-09 Guarded wrap-up, SPARK_AGENT_MODE_OPTIONS became the only mode catalog shared by the Desktop/phone Composer and the Automation/OffPeak
// forms (consumed directly by UI sparkSessionProjection / automationAgentConfigOptions).
// getSparkAgentAvailableModes / getSparkAgentModeSelectOptions / normalizeAvailableSparkMode）。
// Before wave 3 deletes these exports, the mode catalog must first be moved to a non-legacy location, and the catalog itself must not be deleted along with them.
import { formatModelPickerValue } from "./model-selection.js";
import type { SparkSessionMode, SparkSessionSettingsState } from "./forge-protocol/index.js";
import type { SparkConfigOption, SparkTaskModeInfo } from "./forge-task-types-core.js";
const MODEL_CONFIG_ID = "model";
const MODEL_CONFIG_CATEGORY = "model";
const MODE_CONFIG_ID = "mode";
const MODE_CONFIG_CATEGORY = "mode";
const THOUGHT_LEVEL_CONFIG_ID = "thought_level";
const THOUGHT_LEVEL_CONFIG_CATEGORY = "thought_level";
const SPARK_AGENT_MODE_OPTIONS = [
  {
    id: "build",
    name: "Ask before changes",
    description: "Ask before each file changes.",
  },
  {
    id: "guarded",
    name: "Autonomous mode",
    description: "Ask when there’s risk",
  },
  {
    id: "plan",
    name: "Plan mode",
    description: "Inspect the code and present a plan before editing.",
  },
  {
    id: "yolo",
    name: "Full access",
    description: "Edit and run commands with fewer confirmations.",
  },
] as const satisfies readonly SparkTaskModeInfo[];
// Hiding Edit in the menu does not mean deleting the historical value; restore/projection must not downgrade an old edit to build because the candidates changed.
const SPARK_AGENT_MODE_ID_SET = new Set<string>([
  ...SPARK_AGENT_MODE_OPTIONS.map((mode) => mode.id),
  "edit",
]);

// OpenRouter treats `:free` as part of the model ID. The display state of UI/configOptions
// can no longer separate the thought level with a colon, otherwise a draft selection would silently truncate the real modelId.
export function normalizeAvailableSparkMode(mode: SparkSessionMode): string {
  return SPARK_AGENT_MODE_ID_SET.has(mode) ? mode : "build";
}

export function getSparkAgentModeSelectOptions(): NonNullable<SparkConfigOption["options"]> {
  return SPARK_AGENT_MODE_OPTIONS.map((mode) => ({
    value: mode.id,
    name: mode.name,
    description: mode.description,
  }));
}

export function getSparkAgentAvailableModes(): SparkTaskModeInfo[] {
  return SPARK_AGENT_MODE_OPTIONS.map((mode) => ({ ...mode }));
}

export function sparkSessionSettingsToSparkConfigOptions(
  settings: SparkSessionSettingsState,
): SparkConfigOption[] {
  const configOptions: SparkConfigOption[] = [
    {
      id: MODEL_CONFIG_ID,
      name: "Model",
      category: MODEL_CONFIG_CATEGORY,
      type: "select",
      currentValue: formatModelPickerValue(settings.model.current),
      options: settings.model.available.map((model) => {
        const modelThoughtLevels = model.reasoning?.levels.map((level) => level.value);
        const modelDefaultThoughtLevel =
          model.reasoning?.defaultLevel &&
          modelThoughtLevels?.includes(model.reasoning.defaultLevel)
            ? model.reasoning.defaultLevel
            : undefined;
        return {
          value: formatModelPickerValue(model.ref),
          name: model.label,
          description: model.description,
          modelProviderId: model.ref.providerId,
          modelProviderName: model.providerLabel ?? model.ref.providerId,
          ...(modelThoughtLevels ? { modelThoughtLevels } : {}),
          ...(modelDefaultThoughtLevel ? { modelDefaultThoughtLevel } : {}),
        };
      }),
    },
    {
      id: MODE_CONFIG_ID,
      name: "Mode",
      category: MODE_CONFIG_CATEGORY,
      type: "select",
      currentValue: normalizeAvailableSparkMode(settings.mode.current),
      options: getSparkAgentModeSelectOptions(),
    },
  ];
  if (settings.thoughtLevel.enabled) {
    const thoughtLevelValues = new Set(settings.thoughtLevel.available.map((level) => level.value));
    const defaultThoughtLevel =
      settings.thoughtLevel.defaultLevel &&
      thoughtLevelValues.has(settings.thoughtLevel.defaultLevel)
        ? settings.thoughtLevel.defaultLevel
        : undefined;
    configOptions.push({
      id: THOUGHT_LEVEL_CONFIG_ID,
      name: "Thought Level",
      category: THOUGHT_LEVEL_CONFIG_CATEGORY,
      type: "select",
      currentValue:
        settings.thoughtLevel.current ??
        defaultThoughtLevel ??
        settings.thoughtLevel.available[0]?.value ??
        "",
      options: settings.thoughtLevel.available.map((level) => ({
        value: level.value,
        name: level.label,
        description: level.description,
      })),
    });
  }
  return configOptions;
}
