import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { isRealComputerUseProducerInstalled } from "../packages/desktop/scripts/computer-use-producer.mjs";
import { stageSharpIntoBundledAgents } from "../packages/desktop/scripts/sharp-package-assets.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");

export function stageDevCuaPluginRuntime({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  desktopPackageRoot = resolve(repositoryRoot, "packages", "desktop"),
  pluginRoot = resolve(repositoryRoot, "apps", "spark-cli", "packages", "spark-cua-plugin"),
} = {}) {
  if (env.SPARK_CUA_DEV_MODE !== "1") return [];
  // The open-source placeholder package provides no Computer Use native capability and ships no Sharp: nothing is staged without a real producer.
  if (!isRealComputerUseProducerInstalled({ desktopPackageRoot })) return [];

  const manifestPath = resolve(pluginRoot, ".zcode-plugin", "plugin.json");
  if (!existsSync(manifestPath)) {
    throw new Error(
      `[stage-dev-cua-plugin-runtime] CUA plugin manifest is missing: ${manifestPath}`,
    );
  }

  // Fix rationale: sync:cache used to write only Sharp into the final cache, and on desktop restart bootstrap
  // would atomically replace that cache with the source plugin and delete Sharp. The CUA filesystem seed source must be completed first,
  // so every rebuild yields a CUA plugin that can load its native dependencies on its own; Browser Use only provides
  // the shared node_repl host and is no longer the resolution root for CUA native dependencies.
  return stageSharpIntoBundledAgents({
    desktopPackageRoot,
    glmDir: pluginRoot,
    targetPlatform: {
      os: platform,
      arch,
      key: `${platform}-${arch}`,
    },
  });
}
