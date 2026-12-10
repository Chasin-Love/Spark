#!/usr/bin/env node

// Agent runtime assets in the desktop packaged state: put the agent's JS bundle (spark.cjs) into bundled-agents/<platform>/glm,
// executed by the app's built-in Electron Node runtime (ELECTRON_RUN_AS_NODE), replacing the standalone Node binary formerly bundled in the package.
//
// Why this is done:
// - the agent has no native NAPI plugins (ripgrep is WASM, the rest is pure JS), and can run directly on Electron's Node;
// - Electron 41 bundles Node 24.x, consistent with the target runtime of zcode-cli;
// - the size per platform drops from ~180MB to ~16MB, and the same JS works across platforms;
// - the app-server command path does not load @spark/tui, so the TUI is naturally not bundled here.
//
// Remote targets (SSH/WSL/Docker) have no Electron, and the Source Server archive brings its own target Node, so the two do not affect each other.

// Reason for the fix: bootstrap uses rmSync when cleaning the old plugin dist, and a missing import throws ReferenceError before the build.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runCommand } from "../../../scripts/spawn-command.mjs";
import { stageAgentBundle } from "./stage-agent-bundle.mjs";
import {
  isSharpRequiredByComputerUse,
  stageSharpIntoBundledAgents,
} from "./sharp-package-assets.mjs";
import { stageKoffiIntoBundledAgents } from "./koffi-package-assets.mjs";
import { BUNDLED_NPM_VERSION, stageBundledNpm } from "./bundled-npm-assets.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const repoRoot = resolve(desktopRoot, "..", "..");
const cliBundlePath = resolve(repoRoot, "apps/spark-cli/packages/cli/dist/spark.cjs");
const adaptersRoot = resolve(repoRoot, "apps/spark-cli/packages/adapters");
const pnpmRunEnv = {
  ...process.env,
  // pnpm 11 triggers install before running run in the apps/spark-cli sub-workspace;
  // the sub-workspace cannot resolve @spark/shared of the root workspace, so Docker/web app packaging gets stuck at the plugin runtime build.
  PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
};
const BROWSER_USE_PLUGIN_PACKAGE_NAME = "@spark/browser-use-plugin";
const NODE_REPL_HOST_PACKAGE_NAME = "@spark/node-repl-host";
const CUA_PLUGIN_PACKAGE_NAME = "@spark/cua-plugin";

// Platform directory naming: darwin/win32/linux + x64/arm64,
// supports SPARK_TARGET_OS / SPARK_TARGET_ARCH overrides (injected by CI when cross-packaging).
function normalizePlatform(raw) {
  switch (raw) {
    case "mac":
    case "macos":
    case "darwin":
    case "osx":
      return "darwin";
    case "win":
    case "windows":
    case "win32":
      return "win32";
    case "linux":
      return "linux";
    default:
      return raw;
  }
}

function normalizeArch(raw) {
  switch (raw) {
    case "x86_64":
    case "x64":
    case "amd64":
      return "x64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      return raw;
  }
}

const platform = normalizePlatform(process.env.SPARK_TARGET_OS || "") || process.platform;
const arch = normalizeArch(process.env.SPARK_TARGET_ARCH || "") || process.arch;
const platformKey = `${platform}-${arch}`;

const glmDir = resolve(desktopRoot, "bundled-agents", platformKey, "glm");
// The landing spots of spark.cjs / .node-bundle-meta.json are resolved by stage-agent-bundle.mjs itself (same source).
// After the node_repl host was extracted into the standalone package
// @spark/node-repl-host, browser-use no longer produces dist/mcp/server.js, and the CUA assets
// (docs/computer-use.md, scripts/computer-use-client.mjs) also belong to @spark/cua-plugin now.
// This list was missed at that time, and the packaging preparation stage still asked browser-use for those three files, failing directly with missing runtime.
// The dev chain uses requiredDevPluginRuntimeBuilds in scripts/build-desktop-agent-cli.mjs (that one was corrected),
// the two parallel lists are maintained separately, so dev could not detect it - for authoritative ownership see bootstrap/official-plugin-definitions.ts.
const browserUseRequiredRuntimePaths = [
  "scripts/browser-client.mjs",
  "docs/api.json",
  "docs/documents.json",
  "docs/overview.md",
  // documents.json already exposes recording lookup, and the desktop installer must not reuse a runtime lacking the body.
  "docs/recording.md",
  "docs/workflow.md",
  "skills/control-browser/SKILL.md",
  "skills/web-gui-tester/SKILL.md",
];
// The viewer panels of the document plugins (documents / pdf / presentations / spreadsheets) are built by the shared package
// @spark/office-runtime into each plugin's dist/; the plugin packages themselves have no TypeScript source.
const officeInvocationPaths = [
  "scripts/spark_libreoffice.py",
  "scripts/libreoffice-profile/user/registrymodifications.xcu",
  "scripts/libreoffice-profile/user/basic/script.xlc",
  "scripts/libreoffice-profile/user/basic/dialog.xlc",
  "scripts/libreoffice-profile/user/basic/Standard/script.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/dialog.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/Spark.xba",
];

const officeViewerRuntimePaths = ["dist/server.mjs", "dist/ui/assets.json", "dist/ui/panel.html"];
const officialPluginPackages = [
  {
    packageName: "@spark/android-emulator-plugin",
    relativePath: "apps/spark-cli/packages/android-emulator-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    runtimeBuildScript: "scripts/build-mcp.mjs",
    stagedPath: "packages/android-emulator-plugin",
  },
  {
    packageName: "@spark/documents-plugin",
    relativePath: "apps/spark-cli/packages/documents-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/docx/SKILL.md",
      "skills/docx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    runtimeBuildScript: "../office-runtime/scripts/build.mjs",
    stagedPath: "packages/documents-plugin",
  },
  {
    packageName: "@spark/image-search-plugin",
    relativePath: "apps/spark-cli/packages/image-search-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [".mcp.json"],
    stagedPath: "packages/image-search-plugin",
  },
  {
    packageName: "@spark/pdf-plugin",
    relativePath: "apps/spark-cli/packages/pdf-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/pdf/SKILL.md",
      "skills/pdf-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    runtimeBuildScript: "../office-runtime/scripts/build.mjs",
    stagedPath: "packages/pdf-plugin",
  },
  {
    packageName: "@spark/presentations-plugin",
    relativePath: "apps/spark-cli/packages/presentations-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/pptx/SKILL.md",
      "skills/pptx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    runtimeBuildScript: "../office-runtime/scripts/build.mjs",
    stagedPath: "packages/presentations-plugin",
  },
  {
    packageName: "@spark/spreadsheets-plugin",
    relativePath: "apps/spark-cli/packages/spreadsheets-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/xlsx/SKILL.md",
      "skills/xlsx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    runtimeBuildScript: "../office-runtime/scripts/build.mjs",
    stagedPath: "packages/spreadsheets-plugin",
  },
  {
    packageName: "@spark/visualize-plugin",
    relativePath: "apps/spark-cli/packages/visualize-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
      "skills/visualize/SKILL.md",
      "skills/visualize/references/api.md",
      "skills/visualize/references/styles.md",
      "skills/visualize/tweak.md",
      "skills/visualize/LICENSE.md",
      "skills/visualize/scripts/render.py",
      "skills/visualize/assets/visualize.css",
      "skills/visualize/assets/visualize.html",
      "skills/visualize/assets/calendar.js",
      "skills/visualize/assets/runtime-manifest.json",
      "skills/visualize/scripts/vendor.py",
      "skills/visualize/assets/vendor/manifest.json",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js",
      "skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js.LICENSE",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js",
      "skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js.LICENSE",
      "skills/visualize/assets/vendor/lucide-1.17.0.js",
      "skills/visualize/assets/vendor/lucide-1.17.0.js.LICENSE",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js",
      "skills/visualize/assets/vendor/d3-7.9.0.min.js.LICENSE",
      "skills/visualize/widgets/calendar.md",
      "skills/visualize/examples/calendar.html",
      "skills/visualize/assets/standalone-host-bridge.js",
      "skills/visualize/assets/standalone-shell.js",
    ],
    requiredRuntimePaths: [],
    stagedPath: "packages/visualize-plugin",
  },
  {
    // browser-use carries only its own client script and skill/docs; the node_repl MCP runtime belongs to
    // @spark/node-repl-host (see the constant comment above).
    packageName: "@spark/browser-use-plugin",
    relativePath: "apps/spark-cli/packages/browser-use-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: browserUseRequiredRuntimePaths,
    runtimeBuildScript: "scripts/build.mjs",
    stagedPath: "packages/browser-use-plugin",
  },
  {
    packageName: "@spark/ios-simulator-plugin",
    relativePath: "apps/spark-cli/packages/ios-simulator-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    runtimeBuildScript: "scripts/build-mcp.mjs",
    stagedPath: "packages/ios-simulator-plugin",
  },
  {
    // Reason for the fix: restore-legacy-sessions is already registered as an official plugin, but the Electron production package copies only
    // the resources listed here. Missing it would leave the plugin absent from plugins list after a user's production package first starts.
    packageName: "@spark/restore-legacy-sessions-plugin",
    relativePath: "apps/spark-cli/packages/restore-legacy-sessions-plugin",
    requiresRuntime: false,
    stagedPath: "packages/restore-legacy-sessions-plugin",
  },
  {
    packageName: "@spark/skill-creator-plugin",
    relativePath: "apps/spark-cli/packages/skill-creator-plugin",
    requiresRuntime: false,
    stagedPath: "packages/skill-creator-plugin",
  },
  {
    packageName: "@spark/plugin-creator-plugin",
    relativePath: "apps/spark-cli/packages/plugin-creator-plugin",
    requiresRuntime: false,
    stagedPath: "packages/plugin-creator-plugin",
  },
  {
    // Reason for the fix: zcode-guide is already registered as an official default-enabled content-type plugin (see official-plugin-definitions.ts).
    // The Electron production package is not a SEA path, and the official plugin seed depends on resources/glm/packages/*-plugin staged here;
    // missing it would mean the production desktop package cannot seed that plugin on first start, and the user would not get the default-enabled guide skill.
    packageName: "@spark/zcode-guide-plugin",
    relativePath: "apps/spark-cli/packages/zcode-guide-plugin",
    requiresRuntime: false,
    stagedPath: "packages/zcode-guide-plugin",
  },
  {
    // node_repl host: the MCP runtime shared by Browser Use and Computer Use, extracted into a standalone package this round.
    // It has no listing (it does not appear on the plugin marketplace display surface), but the production package's first-start seed must get its dist runtime,
    // otherwise when either bua/cua is enabled it cannot connect to node_repl.
    packageName: "@spark/node-repl-host",
    relativePath: "apps/spark-cli/packages/node-repl-host",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    runtimeBuildScript: "scripts/build.mjs",
    stagedPath: "packages/node-repl-host",
  },
  {
    // The CUA plugin carries only the SDK/skill/docs; the node_repl MCP runtime belongs to @spark/node-repl-host.
    packageName: "@spark/cua-plugin",
    relativePath: "apps/spark-cli/packages/spark-cua-plugin",
    requiresRuntime: false,
    stagedPath: "packages/spark-cua-plugin",
  },
  {
    // design (a default-enabled content-type plugin): the Electron production package relies on the directory staged here for the first-start seed, and missing it
    // leaves the production desktop package without the design skill. The required files match requiredSeedPaths in official-plugin-definitions.ts.
    packageName: "@spark/design-plugin",
    relativePath: "apps/spark-cli/packages/design-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [
      "skills/design/SKILL.md",
      "skills/design/references/app.md",
      "skills/design/references/catalog.md",
      "skills/design/references/check.md",
      "skills/design/references/create.md",
      "skills/design/references/deck.md",
      "skills/design/references/design-system.md",
      "skills/design/references/image.md",
      "skills/design/references/interact.md",
      "skills/design/references/motion.md",
      "skills/design/references/page.md",
      "skills/design/references/redesign.md",
      "skills/design/scripts/adapt-canvas.mjs",
      "skills/design/scripts/audit-page.js",
      "skills/design/scripts/audit.mjs",
      "skills/design/scripts/design-lint.mjs",
      "skills/design/scripts/design-tokens.mjs",
      "skills/design/scripts/import-design-system.mjs",
      "skills/design/scripts/probe.js",
      "hooks/hooks.json",
      "hooks/run-hook.cmd",
      "hooks/design-rules",
    ],
    requiredRuntimePaths: [],
    stagedPath: "packages/design-plugin",
  },
  // superpowers has been taken offline from built-in plugins and now installs on demand from the UI recommendation area; its resources are no longer staged here.
];
// The skill package bundled with the CLI (not a plugin): resolveBundledSkillRoots in bootstrap uses the same candidate directories as official plugins
// to find packages/bundled-skills next to spark.cjs and read it in place. If it is not staged, /workflow in the desktop package would expand into
// "load the dynamic-workflows skill first" while the skill does not exist - exactly the incident shape that moving it out of the uninstallable zcode-guide plugin was meant to fix.
const bundledSkillPack = {
  relativePath: "apps/spark-cli/packages/bundled-skills",
  requiredPaths: [
    "skills/dynamic-workflows/SKILL.md",
    "skills/dynamic-workflows/patterns.md",
    "skills/dynamic-workflows/examples.md",
  ],
  stagedPath: "packages/bundled-skills",
  topLevelPaths: ["README.md", "skills"],
};
const includedOfficialPluginTopLevelPaths = new Set([
  ".mcp.json",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker.
  ".zcode-plugin",
  "README.md",
  // Electron production resource copying has its own separate whitelist, and omitting agents would leave the first-start filesystem seed permanently without sub-agents.
  "agents",
  "commands",
  "dist",
  "docs",
  "hooks",
  "output-styles",
  "package.json",
  "scripts",
  "skills",
  "templates",
]);
const excludedOfficialPluginAssetNames = new Set([
  ".DS_Store",
  ".venv",
  "__pycache__",
  "node_modules",
]);

function shouldCopyOfficialPluginAsset(sourcePath) {
  const name = basename(sourcePath);
  return !excludedOfficialPluginAssetNames.has(name) && !name.endsWith(".pyc");
}
const isBootstrapWithRemote = process.env.SPARK_BOOTSTRAP_WITH_REMOTE === "1";

function buildCliBundle() {
  console.log("[prepare:agent-bundle] building zcode-cli app-server bundle ...");
  // Reuse the repo root script (turbo build:desktop-agent --filter=@spark/cli), which is nearly instant on a cache hit.
  runCommand(process.execPath, [resolve(repoRoot, "scripts/build-desktop-agent-cli.mjs")], {
    cwd: repoRoot,
    env: pnpmRunEnv,
  });
  if (!existsSync(cliBundlePath)) {
    throw new Error(
      `[prepare:agent-bundle] expected cli bundle missing after build: ${cliBundlePath}`,
    );
  }
}

function buildOfficialPluginRuntimes() {
  for (const plugin of officialPluginPackages) {
    if (!plugin.requiresRuntime) continue;
    console.log(`[prepare:agent-bundle] building ${plugin.packageName} runtime ...`);
    if (isBootstrapWithRemote) {
      buildOfficialPluginRuntimeForBootstrap(plugin);
      assertOfficialPluginRuntime(plugin);
      continue;
    }

    runCommand(
      "pnpm",
      ["--dir", resolve(repoRoot, "apps/spark-cli"), "--filter", plugin.packageName, "build"],
      {
        cwd: repoRoot,
        env: pnpmRunEnv,
      },
    );
    assertOfficialPluginRuntime(plugin);
  }
}

function buildOfficialPluginRuntimeForBootstrap(plugin) {
  const pluginRoot = resolve(repoRoot, plugin.relativePath);
  // Bugfix: bootstrap:with-remote builds the remote assets and the desktop agent bundle back to back.
  // When entering the plugin build through pnpm/filter, the tsc shim is easily SIGKILLed in a local low-memory environment;
  // here, only under the bootstrap switch, the equivalent tsc + build-mcp is run directly with the current Node, without changing the plugin's own build script.
  // Bug cause: in the past, except for browser-use, the dist was reused whenever its files were complete, and after a source change bootstrap would still
  // package the previous generation of plugin runtime; all code-type official plugins must be rebuilt this round.
  rmSync(resolve(pluginRoot, "dist"), { recursive: true, force: true });
  // The document plugins have no tsconfig of their own (the source is in office-runtime), and running tsc directly would fail for lack of a project config;
  // only plugins with a tsconfig need this step.
  if (existsSync(resolve(pluginRoot, "tsconfig.json"))) {
    runCommand(process.execPath, ["../../node_modules/typescript/bin/tsc"], {
      cwd: pluginRoot,
      env: process.env,
    });
  }
  runCommand(process.execPath, [plugin.runtimeBuildScript], {
    cwd: pluginRoot,
    env: process.env,
  });
}

function assertOfficialPluginRuntime(plugin) {
  const pluginRoot = resolve(repoRoot, plugin.relativePath);
  for (const relativePath of plugin.requiredRuntimePaths) {
    const runtimePath = resolve(pluginRoot, ...relativePath.split("/"));
    if (!existsSync(runtimePath)) {
      throw new Error(`[prepare:agent-bundle] missing official plugin runtime: ${runtimePath}`);
    }
  }
}

async function stageBundle() {
  // The implementation has been extracted to stage-agent-bundle.mjs: the dev chain (scripts/build-desktop-agent-cli.mjs)
  // must use the same copy, otherwise dev would keep running the stale agent left by the last packaging.
  await stageAgentBundle({ repoRoot, platformKey });
}

function stageOfficialPlugins() {
  for (const plugin of officialPluginPackages) {
    const sourceRoot = resolve(repoRoot, plugin.relativePath);
    // LEGACY COMPAT: pre-rename plugin trees still carry the old marker directory.
    const manifestPath = [".spark-plugin", ".zcode-plugin"]
      .map((marker) => resolve(sourceRoot, marker, "plugin.json"))
      .find((candidate) => existsSync(candidate));
    if (!manifestPath) {
      // Name the plugin and both probe paths: a renamed-but-not-shipped plugin tree used to print "undefined" here.
      throw new Error(
        `[prepare:agent-bundle] missing official plugin manifest for ${plugin.packageName}: no .spark-plugin/plugin.json or .zcode-plugin/plugin.json under ${sourceRoot}`,
      );
    }

    const targetRoot = resolve(glmDir, plugin.stagedPath);
    mkdirSync(targetRoot, { recursive: true });
    for (const entryName of includedOfficialPluginTopLevelPaths) {
      const sourcePath = resolve(sourceRoot, entryName);
      if (!existsSync(sourcePath)) continue;
      cpSync(sourcePath, resolve(targetRoot, entryName), {
        recursive: true,
        filter: shouldCopyOfficialPluginAsset,
      });
    }
    for (const relativePath of plugin.requiredSeedPaths ?? []) {
      const stagedAssetPath = resolve(targetRoot, ...relativePath.split("/"));
      if (!existsSync(stagedAssetPath)) {
        throw new Error(
          `[prepare:agent-bundle] missing staged official plugin seed asset: ${stagedAssetPath}`,
        );
      }
    }
    console.log(`[prepare:agent-bundle] staged official plugin ${plugin.stagedPath}`);
  }
}

function stageBundledSkillPack() {
  const sourceRoot = resolve(repoRoot, bundledSkillPack.relativePath);
  const targetRoot = resolve(glmDir, bundledSkillPack.stagedPath);
  mkdirSync(targetRoot, { recursive: true });
  for (const entryName of bundledSkillPack.topLevelPaths) {
    const sourcePath = resolve(sourceRoot, entryName);
    if (!existsSync(sourcePath)) continue;
    cpSync(sourcePath, resolve(targetRoot, entryName), {
      recursive: true,
      filter: shouldCopyOfficialPluginAsset,
    });
  }
  for (const relativePath of bundledSkillPack.requiredPaths) {
    const stagedAssetPath = resolve(targetRoot, ...relativePath.split("/"));
    if (!existsSync(stagedAssetPath)) {
      throw new Error(
        `[prepare:agent-bundle] missing staged bundled skill asset: ${stagedAssetPath}`,
      );
    }
  }
  console.log(`[prepare:agent-bundle] staged bundled skill pack ${bundledSkillPack.stagedPath}`);
}

// The npm/npx fallback of stdio MCP (when the user has not installed Node, the Electron Node runs the bundled npm).
// The tarball is cached by sha512 in node_modules/.cache, so repeated packaging no longer downloads.
async function stageBundledNpmRuntime() {
  const stagedRoot = await stageBundledNpm({
    cacheDir: resolve(repoRoot, "node_modules", ".cache", "zcode-bundled-npm"),
    glmDir,
  });
  console.log(`[prepare:agent-bundle] staged npm@${BUNDLED_NPM_VERSION} into ${stagedRoot}`);
}

function stageSharpForNodeReplPlugin() {
  if (!isSharpRequiredByComputerUse({ desktopPackageRoot: desktopRoot })) {
    console.log(
      "[prepare:agent-bundle] Computer Use package does not declare sharp, skip sharp staging",
    );
    return;
  }
  // `sharp` is still externalized - it contains a native .node that cannot be inlined, and at runtime it is resolved from the node_modules of **the package it lives in**.
  // Since 2026-09-11 the bundle of the node_repl host belongs to @spark/node-repl-host, so sharp must be
  // staged into the host directory, otherwise `import sharp` in the host cannot be resolved in the packaged app.
  // The native dependencies of CUA screenshot / get_app_state still have to go into the CUA plugin's own node_modules;
  // the Browser Use directory keeps one compatibility staging. All three stagings sit under plugin subdirectories, to avoid
  // electron-builder filtering the node_modules at the root of extraResources.
  const pluginStagedDirs = [
    [NODE_REPL_HOST_PACKAGE_NAME, resolve(glmDir, "packages", "node-repl-host")],
    [BROWSER_USE_PLUGIN_PACKAGE_NAME, resolve(glmDir, "packages", "browser-use-plugin")],
    [CUA_PLUGIN_PACKAGE_NAME, resolve(glmDir, "packages", "spark-cua-plugin")],
  ];
  for (const [packageName, pluginStagedDir] of pluginStagedDirs) {
    if (![".spark-plugin", ".zcode-plugin"].some((marker) => existsSync(resolve(pluginStagedDir, marker, "plugin.json")))) {
      console.log(`[prepare:agent-bundle] ${packageName} not staged, skip sharp staging`);
      continue;
    }
    stageSharpIntoBundledAgents({
      desktopPackageRoot: desktopRoot,
      glmDir: pluginStagedDir,
      targetPlatform: { os: platform, arch },
    });
    console.log(
      `[prepare:agent-bundle] staged sharp into ${resolve(pluginStagedDir, "node_modules")} (${platform}-${arch})`,
    );
  }
}

function stageKoffiForCuaPlugin() {
  const cuaPluginStagedDir = resolve(glmDir, "packages", "spark-cua-plugin");
  if (![".spark-plugin", ".zcode-plugin"].some((marker) => existsSync(resolve(cuaPluginStagedDir, marker, "plugin.json")))) {
    console.log("[prepare:agent-bundle] spark-cua-plugin not staged, skip koffi staging");
    return;
  }
  stageKoffiIntoBundledAgents({
    koffiPackageRoot: adaptersRoot,
    glmDir: cuaPluginStagedDir,
    targetPlatform: { os: platform, arch },
  });
  console.log(
    `[prepare:agent-bundle] staged koffi into ${resolve(cuaPluginStagedDir, "node_modules")} (${platform}-${arch})`,
  );
}

// Reason for the fix: when the Electron production package carries only resources/glm/spark.cjs, near the app-server process's
// __dirname there is no official plugin directory, the startup seed cannot find a source, and the user side would not automatically get the built-in plugins.
// Here the official plugins are placed at glm/packages/*-plugin as the bootstrap rootCandidates expect,
// so that when the Electron Node runs spark.cjs it reuses the same filesystem seed logic.
// The declaration generation of the browser-use runtime depends on @spark/core/dist. A clean CI checkout has no such artifact,
// so the CLI dependencies must be built first, then the official plugins; a leftover dist on developer machines once masked this ordering problem.
buildCliBundle();
buildOfficialPluginRuntimes();
await stageBundle();
stageOfficialPlugins();
stageBundledSkillPack();
await stageBundledNpmRuntime();
stageKoffiForCuaPlugin();
stageSharpForNodeReplPlugin();
