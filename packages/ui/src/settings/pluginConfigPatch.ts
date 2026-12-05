import type { SparkPluginInfo, SparkPluginUserConfigOption } from "@spark/shared";

export type PluginOptionDraftValue = string | number | boolean | null;

export interface PluginConfigPatch {
  options: Record<string, string | number | boolean>;
  clearOptionKeys: string[];
}

/**
 * Construct the Plugin config write patch.
 *
 * `configuredOptions` is the effective value of the current scope, and must not be written back
 * as a whole draft on save; otherwise changing just one field on the Workspace page would also solidify the other fields of User/default into a
 * Workspace override. Only fields that explicitly produced a draft belong to this write.
 */
export function buildPluginConfigPatch(
  plugin: Pick<SparkPluginInfo, "userConfig">,
  drafts: Record<string, PluginOptionDraftValue | undefined>,
): PluginConfigPatch {
  const options: Record<string, string | number | boolean> = {};
  const clearOptionKeys: string[] = [];

  for (const [key, option] of Object.entries(plugin.userConfig ?? {}) as [
    string,
    SparkPluginUserConfigOption,
  ][]) {
    const draft = drafts[key];
    if (draft === undefined) continue;
    if (draft === null) {
      clearOptionKeys.push(key);
      continue;
    }

    // An empty string for Sensitive still means "do not modify the existing value", and only null is an explicit clear.
    if (option.sensitive && draft === "") continue;

    if (option.type === "number") {
      const numeric = typeof draft === "number" ? draft : Number(draft);
      if (Number.isFinite(numeric)) options[key] = numeric;
      continue;
    }
    options[key] = draft;
  }

  return { options, clearOptionKeys };
}
