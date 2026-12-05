/**
 * #76 (his pick, 13-A, warn-only): a project folder can switch ON a plugin you already
 * installed through its own .spark/config.json (plugins.enabledPlugins). That plugin's hooks,
 * skills and MCP servers then load in the session. Nothing is blocked; one line is logged per
 * plugin so the user can see it and undo it.
 */
export interface PluginEnableConfigLike {
  readonly plugins?: { readonly enabledPlugins?: Readonly<Record<string, boolean>> };
}

/** Plugin ids that the project turns on but the user's own config does not. */
export function findProjectEnabledPlugins(
  userConfig: PluginEnableConfigLike,
  projectConfig: PluginEnableConfigLike,
): string[] {
  const user = userConfig.plugins?.enabledPlugins ?? {};
  return Object.entries(projectConfig.plugins?.enabledPlugins ?? {})
    .filter(([id, on]) => on === true && user[id] !== true)
    .map(([id]) => id)
    .sort();
}

export function warnProjectEnabledPlugins(input: {
  readonly userConfig: PluginEnableConfigLike;
  readonly projectConfig: PluginEnableConfigLike;
  readonly projectPath: string | undefined;
  readonly warn: (message: string, fields: Record<string, unknown>) => void;
}): string[] {
  const ids = findProjectEnabledPlugins(input.userConfig, input.projectConfig);
  for (const id of ids) {
    input.warn(
      `This project turns on plugin ${id}; its hooks, skills and MCP servers load in this session. Nothing is blocked. To undo, remove it from plugins.enabledPlugins in the project config.`,
      { configPath: input.projectPath, pluginId: id, event: "config.project_plugin.enabled" },
    );
  }
  return ids;
}
