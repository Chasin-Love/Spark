import type {
  SparkConfigOption,
  SparkMessageWithParts,
  ModelSelection,
  SparkSessionMode,
  SparkSessionSettingsState,
  SparkSessionStateSnapshot,
  SparkTaskModeInfo,
} from "@spark/shared";
import {
  formatModelPickerValue as formatSharedModelSelection,
  getSparkAgentAvailableModes as getSharedSparkAgentAvailableModes,
  normalizeAvailableSparkMode as normalizeSharedAvailableSparkMode,
  sparkSessionSettingsToSparkConfigOptions,
} from "@spark/shared";

export const MODEL_CONFIG_ID = "model";
export const MODE_CONFIG_ID = "mode";
export const THOUGHT_LEVEL_CONFIG_ID = "thought_level";

export function formatModelPickerValue(ref: ModelSelection | undefined): string {
  return formatSharedModelSelection(ref);
}

function resolveLatestMessageModelSelection(
  messages: readonly SparkMessageWithParts[],
): ModelSelection | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const model = messages[index]?.info.model;
    if (model) {
      return model;
    }
  }
  return undefined;
}

function resolveTaskMetaModelSelectionFromSnapshot(
  snapshot: Pick<SparkSessionStateSnapshot, "messages" | "settings">,
): ModelSelection | undefined {
  // Historical resume could overwrite settings.current with the app's current default model,
  // while the message info.model still keeps the model actually used. The task meta is a history-recovery hint,
  // and should prefer recording the model actually used by the latest message, avoiding a wrong snapshot continuing to pollute the task index.
  return resolveLatestMessageModelSelection(snapshot.messages) ?? snapshot.settings.model.current;
}

export function formatTaskMetaModelSelectionFromSnapshot(
  snapshot: Pick<SparkSessionStateSnapshot, "messages" | "settings">,
): string {
  return formatModelPickerValue(resolveTaskMetaModelSelectionFromSnapshot(snapshot));
}

export function normalizeAvailableSparkMode(mode: SparkSessionMode): string {
  return normalizeSharedAvailableSparkMode(mode);
}

export function getSparkAgentAvailableModes(): SparkTaskModeInfo[] {
  return getSharedSparkAgentAvailableModes();
}

export function settingsToConfigOptions(settings: SparkSessionSettingsState): SparkConfigOption[] {
  // The service side once maintained a three-item mode allowlist that was not synced after edit mode shipped,
  // so on a mode switch mode_update would overwrite the UI menu with build/plan/yolo. The shared source of truth is reused uniformly here.
  return sparkSessionSettingsToSparkConfigOptions(settings);
}
