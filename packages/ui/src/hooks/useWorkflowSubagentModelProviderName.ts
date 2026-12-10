import { useMemo } from "react";
import type { SparkConfigOption } from "@spark/shared";
import { selectWorkspaceSparkState, useSparkSessionStore } from "@/store/sparkSessionStore.js";

/**
 * Where the subagent model's provider name comes from: the session's model list
 * (the category === "model" entry of the workspace configOptions) already carries
 * `modelProviderId` / `modelProviderName`, so there is no need to open a second provider catalog for one line of text.
 *
 * Only the **name** is given, not the id: `modelProviderName` falls back to the providerId itself when there is no providerLabel
 * (see sparkSessionSettingsToConfigOptions), and that kind of "name" counts as nothing here: a providerId never appears
 * on screen (on the team plan it is a UUID).
 */
function workflowSubagentProviderNameLookup(
  configOptions: readonly SparkConfigOption[] | null | undefined,
): ((providerId: string) => string | undefined) | undefined {
  const entries = configOptions?.find((option) => option.category === "model")?.options;
  if (entries === undefined) {
    return undefined;
  }
  const names = new Map<string, string>();
  for (const entry of entries) {
    const providerId = entry.modelProviderId?.trim();
    const providerName = entry.modelProviderName?.trim();
    if (!providerId || !providerName || providerName === providerId) {
      continue;
    }
    if (!names.has(providerId)) {
      names.set(providerId, providerName);
    }
  }
  return names.size === 0 ? undefined : (providerId: string) => names.get(providerId);
}

/**
 * The hook form of the table above. When workspacePath is absent (the host cannot give a scope) there is no lookup function:
 * the name-joining rule then falls back to the bare modelId, which is a deliberate fallback, not a defect.
 */
export function useWorkflowSubagentModelProviderName(
  workspacePath: string | undefined,
  workspaceIdentity?: string,
): ((providerId: string) => string | undefined) | undefined {
  const configOptions = useSparkSessionStore((state) =>
    workspacePath === undefined
      ? undefined
      : selectWorkspaceSparkState(state, workspacePath, workspaceIdentity).configOptions,
  );
  return useMemo(() => workflowSubagentProviderNameLookup(configOptions), [configOptions]);
}
