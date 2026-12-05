import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stageAgentBundle } from "../packages/desktop/scripts/stage-agent-bundle.mjs";
import { runCommand } from "./spawn-command.mjs";

// adapters tsc OOMs (exit 134) on memory-constrained machines, so the whole build chain gets a higher heap limit.
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + " " : ""}--max-old-space-size=8192`;
import { stageDevCuaPluginRuntime } from "./stage-dev-cua-plugin-runtime.mjs";
import { resolveBuiltinProviderBuildEnvironment } from "./builtin-provider-config.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const useTurboBuild = process.env.SPARK_DESKTOP_AGENT_BUILD_MODE === "turbo";
const useBootstrapWithRemoteBuild = process.env.SPARK_BOOTSTRAP_WITH_REMOTE === "1";
const pnpmRunEnv = {
  ...process.env,
  SPARK_ENV: await resolveBuiltinProviderBuildEnvironment({ root: repoRoot }),
  // pnpm 11's verify-deps-before-run triggers a pnpm install before every run inside the apps/spark-cli
  // sub-workspace; the sub-workspace at runtime depends on the root repo's @spark/shared,
  // which an automatic install cannot resolve, so dev:desktop:test and E2E onPrepare failed.
  PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
};
// Bug root cause: when the filesystem plugin seed lacks the Sharp closure, the error only surfaces at screenshot/zoom time.
// This script serves local Dev, prebuild, the server CLI and the packaged desktop agent alike; all three build branches
// must complete the same copyable runtime. SPARK_CUA_DEV_MODE is passed only to the staging helper and never enters the final
// product/runtime environment, so what is described here is the staging input, not the product run mode.
const cuaPluginRuntimeStagingEnv = {
  ...process.env,
  SPARK_CUA_DEV_MODE: "1",
};
// Fix rationale: the desktop Agent build has two paths - ordinary pnpm and bootstrap:with-remote running tsc directly.
// The two paths used to maintain their dependency order separately; when @spark/telemetry was added only the bootstrap dependency was updated,
// and in a clean CI telemetry/dist does not exist yet, so bootstrap failed because it could not resolve the type entry.
// Both paths now derive from this single ordered list, avoiding another drift the next time a workspace dependency is added.
const cliWorkspaceBuilds = [
  { packageName: "@spark/shared-types", packageDir: "shared-types" },
  { packageName: "@spark/contracts", packageDir: "contracts" },
  // dynamic-workflow's tsc build depends on the gitignored libs.generated.ts,
  // and the bare-tsc path (runBootstrapWithRemoteBuild) does not run the package build script,
  // so the generation script must run first; it must come before @spark/core, because core depends on dynamic-workflow.
  {
    packageName: "@spark/dynamic-workflow",
    packageDir: "dynamic-workflow",
    prepareScript: "scripts/generate-libs.mjs",
  },
  // dynamic-workflow-runtime's type entry is dist/index.d.ts, so it must build before bootstrap.
  { packageName: "@spark/dynamic-workflow-runtime", packageDir: "dynamic-workflow-runtime" },
  { packageName: "@spark/core", packageDir: "core" },
  { packageName: "@spark/adapters", packageDir: "adapters" },
  { packageName: "@spark/i18n", packageDir: "i18n" },
  { packageName: "@spark/telemetry", packageDir: "telemetry" },
  { packageName: "@spark/bootstrap", packageDir: "bootstrap" },
];
// An official plugin's manifest could be filesystem-seeded while server.js was missing, only erroring when the session
// connected to MCP - a half-started state of "Helper ready but the CUA tool does not exist". Every standalone MCP runtime
// needed by ordinary Dev must be registered centrally, and the real entry file verified after the build, before the Agent bundle is allowed to start.
// Bug cause: this script is also the only plugin build entry for Source Server archive staging (stageCli.ts ensureAgentBundle).
// After the legacy prepare-prebuilds.mjs was deleted, android-emulator / ios-simulator's
// dist/mcp/server.js was no longer produced by any remote build step, and with plugin dist gitignored, a clean CI would package
// plugins missing their MCP entry into the archive. Every official plugin whose plugin.json declares mcpServers must be registered here.
const requiredDevPluginRuntimeBuilds = [
  {
    packageName: "@spark/android-emulator-plugin",
    artifactPath: "android-emulator-plugin/dist/mcp/server.js",
  },
  {
    packageName: "@spark/ios-simulator-plugin",
    artifactPath: "ios-simulator-plugin/dist/mcp/server.js",
  },
  {
    // node_repl host: shared by Browser Use and Computer Use; the artifact belongs to its own package.
    packageName: "@spark/node-repl-host",
    artifactPath: "node-repl-host/dist/mcp/server.js",
  },
  {
    // browser-use's own runtime is down to just browser-client; it no longer carries the host.
    packageName: "@spark/browser-use-plugin",
    artifactPath: "browser-use-plugin/scripts/browser-client.mjs",
  },
  // The document plugin's viewer panel server is built by office-runtime; if dev doesn't build it, the panel entry is visible but MCP startup fails.
  ...["documents", "pdf", "presentations", "spreadsheets"].map((name) => ({
    packageName: `@spark/${name}-plugin`,
    artifactPath: `${name}-plugin/dist/server.mjs`,
  })),
  // Spark: the retired Sites plugin (vendor cloud deploy) is no longer built here.
];
const defaultBuildFilters = [
  ...cliWorkspaceBuilds.map(({ packageName }) => packageName),
  ...requiredDevPluginRuntimeBuilds.map(({ packageName }) => packageName),
];

async function verifyRequiredDevPluginRuntimeArtifacts() {
  for (const runtime of requiredDevPluginRuntimeBuilds) {
    const artifactPath = resolve(repoRoot, "apps/spark-cli/packages", runtime.artifactPath);
    try {
      await access(artifactPath);
    } catch (error) {
      throw new Error(
        `[build-desktop-agent-cli] ${runtime.packageName} build succeeded without required MCP runtime: ${artifactPath}`,
        { cause: error },
      );
    }
  }
}

/**
 * Stage the freshly built agent bundle into bundled-agents.
 *
 * Mandatory: when dev is unpackaged, the agent binary is resolved by desktopRuntimeEnv.ts's
 * resolveBundledSparkAgentBinaryPath(), whose only candidate is bundled-agents/ - there is no
 * cli/dist/. Relying on the packaging chain alone would keep dev running whatever the last packaging left behind - measured
 * 3 days stale in practice, with every agent CLI change silently inert in dev, disguising "the change never landed" as "the code has no effect".
 * The implementation shares stage-agent-bundle.mjs with the packaging chain, so the two sides can no longer drift apart.
 *
 * dev only runs the host platform, so platformKey is taken straight from process; the packaging chain resolves its own cross-platform targets.
 */
async function stageDevAgentBundle() {
  await stageAgentBundle({
    repoRoot,
    platformKey: `${process.platform}-${process.arch}`,
  });
}

function runBootstrapWithRemoteBuild() {
  // Bug cause: bootstrap used to treat the existence of dist/spark.cjs as this round already built,
  // putting the previous generation's Agent into the Source Server archive even after source changes. A bootstrap success must mean a real rebuild this round.
  for (const { packageDir, prepareScript } of cliWorkspaceBuilds) {
    // bootstrap:with-remote builds the agent bundle during the remote assets stage.
    // Running tsc package by package through pnpm goes through the shim/env node layer again, which tends to hang for long stretches in low-memory local environments.
    // Only bootstrap-specific environment variables take effect here; the current Node is reused directly to launch the TypeScript CLI.
    // bare tsc bypasses the package build script, so packages with a prepareScript (dynamic-workflow)
    // must first run their generation script manually to fill in the gitignored libs.generated.ts, or tsc errors out on the missing file.
    if (prepareScript) {
      runCommand(process.execPath, [prepareScript], {
        cwd: `apps/spark-cli/packages/${packageDir}`,
        env: pnpmRunEnv,
        stdio: "inherit",
      });
    }
    runCommand(process.execPath, ["../../node_modules/typescript/bin/tsc"], {
      cwd: `apps/spark-cli/packages/${packageDir}`,
      env: pnpmRunEnv,
      stdio: "inherit",
    });
  }

  runCommand(process.execPath, ["scripts/build.mjs", "--desktop-agent"], {
    cwd: "apps/spark-cli/packages/cli",
    env: pnpmRunEnv,
    stdio: "inherit",
  });
}

if (useBootstrapWithRemoteBuild) {
  runBootstrapWithRemoteBuild();
  await stageDevAgentBundle();
  stageDevCuaPluginRuntime({ env: cuaPluginRuntimeStagingEnv });
  process.exit(0);
}

if (!useTurboBuild) {
  // The Linux container demo has no repo-level turbo root, so `turbo --cwd apps/spark-cli`
  // treats apps/spark-cli as the root directory and rejects turbo.json inputs pointing at ../../packages/shared.
  // Meanwhile the agent sub-workspace does not contain the root packages/shared, yet agent packages depend on @spark/shared.
  // So the default switched to an explicit pnpm package-order build from the repo root workspace, avoiding the WDIO pre-build stalling on sub-workspace resolution.
  for (const filter of defaultBuildFilters) {
    runCommand("pnpm", ["--filter", filter, "build"], {
      env: pnpmRunEnv,
      stdio: "inherit",
    });
  }

  await verifyRequiredDevPluginRuntimeArtifacts();
  runCommand("pnpm", ["--filter", "@spark/cli", "build:desktop-agent"], {
    env: pnpmRunEnv,
    stdio: "inherit",
  });
  await stageDevAgentBundle();
  stageDevCuaPluginRuntime({ env: cuaPluginRuntimeStagingEnv });
  process.exit(0);
}

runCommand(
  "pnpm",
  [
    "exec",
    "turbo",
    "--skip-infer",
    "--cwd",
    "apps/spark-cli",
    "run",
    "build:desktop-agent",
    "--filter=@spark/cli",
  ],
  {
    env: pnpmRunEnv,
    stdio: "inherit",
  },
);
await stageDevAgentBundle();
stageDevCuaPluginRuntime({ env: cuaPluginRuntimeStagingEnv });
