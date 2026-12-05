import {
  createCatalogSkillPort,
  createSkillCatalogSource,
  type CatalogSkillPort,
} from "@spark/adapters/skills/catalog";
import { resolvePath, type ConfigResult } from "@spark/adapters/config";
import { discoverWorkspaceHookConfigPathsAsync } from "@spark/shared/workspace-hook-discovery";
import type { Logger, PluginLoadOutcome, SkillRoot } from "@spark/contracts";
import type { SparkAppOptions } from "./types.js";
import { getPluginStorageRoot } from "./paths.js";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  OFFICIAL_VISUALIZE_PLUGIN_ID,
} from "./official-plugin-definitions.js";
import { collectDynamicWorkflowDisabledSkillPaths } from "./dynamic-workflow-gate.js";

/**
 * The session skill port reads the process-level live catalog (rules in root docs/skills-live-catalog.md).
 * The config file path is the same one as the MCP config source: both watch the same commit points, and the same path shares system handles in-process.
 */
export async function createAppSkillPort(input: {
  options: SparkAppOptions;
  configResult: ConfigResult;
  pluginOutcome: PluginLoadOutcome;
  bundledSkillRoots: readonly SkillRoot[];
  cliStorageRoot: string;
  workingDirectory: string;
  logger: Logger;
}): Promise<CatalogSkillPort> {
  const { options, configResult, workingDirectory } = input;
  const projectPaths = await discoverWorkspaceHookConfigPathsAsync({
    workingDirectory,
    explicitProjectConfigPath: options.projectConfigPath,
    includeMissing: true,
  });
  const userPath = options.skipUserConfig ? undefined : configResult.sources.user.path;
  const sourceOptions = {
    homeDirectory: resolvePath("~/"),
    workingDirectory,
    additionalDirectories: options.additionalDirectories,
    configPaths: [...projectPaths.map((ref) => ref.path), ...(userPath ? [userPath] : [])],
    userConfigPath: userPath,
    pluginStorageRoot: options.pluginStorageRoot ?? getPluginStorageRoot(input.cliStorageRoot),
    pluginRoots: input.pluginOutcome.plugins,
    defaultEnabledPlugins: new Set(DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS),
    bundledRoots: input.bundledSkillRoots,
    // With dynamic workflows off, do not offer the dynamic-workflows skill:
    // with all ten tools absent, letting the model read "how to write a workflow script" would only induce it to call tools that do not exist.
    fixedDisabledPaths:
      options.runtimeConfig?.dynamicWorkflowEnabled === false
        ? collectDynamicWorkflowDisabledSkillPaths(input.bundledSkillRoots)
        : [],
    // A terminal session has no inline-view host; only official-plugin identities are filtered, consistent with the startup visualize gate.
    excludedPluginIds: options.includeVisualize ? [] : [OFFICIAL_VISUALIZE_PLUGIN_ID],
    logger: input.logger,
  };
  const source = options.skillCatalogSourceRegistry
    ? await options.skillCatalogSourceRegistry.acquire(sourceOptions)
    : await createSkillCatalogSource(sourceOptions);
  return createCatalogSkillPort(source);
}
