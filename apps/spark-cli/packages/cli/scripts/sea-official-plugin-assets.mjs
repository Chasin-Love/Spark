import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { CUA_SEA_TARGETS, collectCuaRuntimeFiles } from "./sea-cua-runtime-assets.mjs";

export const seaOfficialPluginAssetPrefix = "forge-official-plugins/";
export const seaOfficialPluginManifestAssetKey = `${seaOfficialPluginAssetPrefix}manifest.json`;
const browserUseRequiredRuntimePaths = [
  "scripts/browser-client.mjs",
  "docs/api.json",
  "docs/documents.json",
  "docs/overview.md",
  // The recording lookup is the model entry of the screen-recording API; SEA must not accept plugin assets with missing bodies.
  "docs/recording.md",
  "docs/workflow.md",
  "skills/control-browser/SKILL.md",
  "skills/web-gui-tester/SKILL.md",
];

// Build artifacts of the document plugin view panels (office-runtime outputs into each plugin dist/).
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

export const officialSeaPlugins = [
  {
    marketplace: "spark-plugins-official",
    name: "visualize",
    packageName: "@spark/visualize-plugin",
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
    rootPath: join("packages", "visualize-plugin"),
    version: "0.1.2",
  },
  {
    // The node_repl host: the shared runtime artifact of Browser Use and Computer Use, not a user-facing plugin itself
    // (no skill, no marketplace listing). It must always be embedded with the release, otherwise neither capability has a host to run on when enabled.
    marketplace: "spark-plugins-official",
    name: "node-repl-host",
    packageName: "@spark/node-repl-host",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    rootPath: join("packages", "node-repl-host"),
    version: "0.7.1",
  },
  {
    marketplace: "spark-plugins-official",
    name: "android-emulator",
    packageName: "@spark/android-emulator-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    rootPath: join("packages", "android-emulator-plugin"),
    version: "0.1.3",
  },
  {
    marketplace: "spark-plugins-official",
    name: "documents",
    packageName: "@spark/documents-plugin",
    // Since 0.2.0 it carries a view panel: SEA must validate the office-runtime-built server and panel assets before embedding.
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/docx/SKILL.md",
      "skills/docx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    rootPath: join("packages", "documents-plugin"),
    // Reason for the fix: the SEA manifest must sync with the package, plugin manifest and official definition, avoiding a release embedding an old version.
    version: "0.2.10",
  },
  {
    marketplace: "spark-plugins-official",
    name: "image-search",
    packageName: "@spark/image-search-plugin",
    requiresRuntime: false,
    requiredSeedPaths: [".mcp.json", "dist/server.mjs"],
    rootPath: join("packages", "image-search-plugin"),
    // Reason for the fix: the SEA manifest must sync with the package, plugin manifest and official definition, avoiding a release embedding an old version.
    version: "0.2.0",
  },
  {
    marketplace: "spark-plugins-official",
    name: "pdf",
    packageName: "@spark/pdf-plugin",
    // Since 0.2.0 it carries a view panel: SEA must validate the office-runtime-built server and panel assets before embedding.
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/pdf/SKILL.md",
      "skills/pdf-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    rootPath: join("packages", "pdf-plugin"),
    // Reason for the fix: the SEA manifest must sync with the package, plugin manifest and official definition, avoiding a release embedding an old version.
    version: "0.2.11",
  },
  {
    marketplace: "spark-plugins-official",
    name: "presentations",
    packageName: "@spark/presentations-plugin",
    // Since 0.2.0 it carries a view panel: SEA must validate the office-runtime-built server and panel assets before embedding.
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/pptx/SKILL.md",
      "skills/pptx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    rootPath: join("packages", "presentations-plugin"),
    // Reason for the fix: the SEA manifest must sync with the package, plugin manifest and official definition, avoiding a release embedding an old version.
    version: "0.2.10",
  },
  {
    marketplace: "spark-plugins-official",
    name: "spreadsheets",
    packageName: "@spark/spreadsheets-plugin",
    // Since 0.2.0 it carries a view panel: SEA must validate the office-runtime-built server and panel assets before embedding.
    requiresRuntime: true,
    requiredRuntimePaths: officeViewerRuntimePaths,
    requiredSeedPaths: [
      "skills/xlsx/SKILL.md",
      "skills/xlsx-viewer/SKILL.md",
      ...officeInvocationPaths,
    ],
    rootPath: join("packages", "spreadsheets-plugin"),
    // Reason for the fix: the SEA manifest must sync with the package, plugin manifest and official definition, avoiding a release embedding an old version.
    version: "0.2.10",
  },
  {
    // browser-use uses the real node_repl MCP runtime; SEA must validate and embed server.js.
    marketplace: "spark-plugins-official",
    name: "browser-use",
    packageName: "@spark/browser-use-plugin",
    requiresRuntime: true,
    // The Browser Use runtime, client, API docs and skills are one release unit;
    // the SEA build must reject any missing item before embedding, not leaving a broken artifact to be found at user startup.
    requiredRuntimePaths: browserUseRequiredRuntimePaths,
    rootPath: join("packages", "browser-use-plugin"),
    // When the SEA manifest still points at the old version, the runtime fails the exact match against the official definition,
    // so the release does not seed browser-use and cannot assemble the host node_repl MCP.
    version: "0.5.2",
  },
  {
    marketplace: "spark-plugins-official",
    name: "ios-simulator",
    packageName: "@spark/ios-simulator-plugin",
    requiresRuntime: true,
    requiredRuntimePaths: ["dist/mcp/server.js"],
    rootPath: join("packages", "ios-simulator-plugin"),
    version: "0.1.0",
  },
  {
    marketplace: "spark-plugins-official",
    name: "restore-legacy-sessions",
    packageName: "@spark/restore-legacy-sessions-plugin",
    requiresRuntime: false,
    rootPath: join("packages", "restore-legacy-sessions-plugin"),
    version: "0.1.0",
  },
  {
    marketplace: "spark-plugins-official",
    name: "skill-creator",
    packageName: "@spark/skill-creator-plugin",
    requiresRuntime: false,
    rootPath: join("packages", "skill-creator-plugin"),
    version: "0.1.0",
  },
  {
    marketplace: "spark-plugins-official",
    name: "plugin-creator",
    packageName: "@spark/plugin-creator-plugin",
    requiresRuntime: false,
    rootPath: join("packages", "plugin-creator-plugin"),
    version: "0.1.1",
  },
  {
    // Pure content type (only provides skills): requiresRuntime:false, the SEA build does not validate dist/mcp/server.js.
    // The version must bump in sync with package.json / plugin.json / official-plugin-definitions.ts -
    // the runtime matches SEA assets exactly by (name, version); lagging here would keep the whole plugin from seeding under SEA
    // (the established lesson of browser-use 0.3.1, pinned by build-sea.test.mjs:564 across all four places).
    // 0.3.0: `/workflow` and the dynamic-workflows skill moved out of this plugin (see sea-bundled-skill-assets.mjs).
    marketplace: "spark-plugins-official",
    name: "forge-guide",
    packageName: "@spark/forge-guide-plugin",
    requiresRuntime: false,
    requiredSeedPaths: ["skills/forge-configuration-guide/SKILL.md"],
    rootPath: join("packages", "forge-guide-plugin"),
    version: "0.3.0",
  },
  {
    // design: pure content type (skills + design resources + SessionStart hook), requiresRuntime:false.
    // requiredSeedPaths matches OFFICIAL_DESIGN_REQUIRED_SEED_PATHS of official-plugin-definitions.ts;
    // the version bumps in sync with package.json / plugin.json / definitions.
    marketplace: "spark-plugins-official",
    name: "design",
    packageName: "@spark/design-plugin",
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
    rootPath: join("packages", "design-plugin"),
    version: "0.8.0",
  },
  {
    // Only built into darwin / win SEA: the in-process broker needs the ax_native.node and sharp runtime seeded with the plugin,
    // see apps/spark-cli/docs/design/v2/cua-standalone-in-process-broker.md, the SEA release.
    collectRuntimeFiles: collectCuaRuntimeFiles,
    marketplace: "spark-plugins-official",
    name: "computer-use",
    packageName: "@spark/cua-plugin",
    requiredSeedPaths: [
      "docs/computer-use.md",
      "scripts/computer-use-client.mjs",
      "skills/computer-use/SKILL.md",
    ],
    requiresRuntime: false,
    rootPath: join("packages", "spark-cua-plugin"),
    targets: CUA_SEA_TARGETS,
    version: "0.6.6",
  },
  // superpowers has been taken off the built-in plugins, moving to on-demand install via the UI recommendation area; it is no longer in the SEA asset manifest here.
];

export const collectSeaOfficialPluginAssets = async ({
  cuaRuntime,
  requireRuntime = false,
  root,
  stagingDirectory,
  target,
} = {}) => {
  const files = [];
  const assets = {};
  const plugins = [];

  await rm(stagingDirectory, {
    force: true,
    recursive: true,
  });

  for (const plugin of officialSeaPlugins) {
    if (plugin.targets && !plugin.targets.includes(target)) continue;
    const runtimeFiles = plugin.collectRuntimeFiles
      ? await plugin.collectRuntimeFiles({
          ...cuaRuntime,
          root,
          stagingDirectory: join(stagingDirectory, plugin.name),
          target,
        })
      : [];
    if (runtimeFiles === null) continue;
    const pluginRoot = resolve(root, plugin.rootPath);
    assertPluginRoot(pluginRoot, plugin);
    assertPluginRequiredSeedAssets(pluginRoot, plugin);
    // Content-type plugins that only provide skills have no MCP server, so requiresRuntime:false skips the validation;
    // other runtime plugins are still validated here, avoiding releases missing an executable entry.
    if (requireRuntime && plugin.requiresRuntime !== false) assertPluginRuntime(pluginRoot, plugin);

    const pluginFiles = [];
    const pluginSources = [];
    for await (const sourcePath of walkFiles(pluginRoot)) {
      const relativePath = relative(pluginRoot, sourcePath);
      if (shouldIncludePluginFile(relativePath)) pluginSources.push({ relativePath, sourcePath });
    }
    for (const file of runtimeFiles) {
      pluginSources.push({ relativePath: file.path.split("/").join(sep), sourcePath: file.sourcePath });
    }
    for (const { relativePath, sourcePath } of pluginSources) {
      const bytes = await readFile(sourcePath);
      const sourceStats = await stat(sourcePath);
      const assetPath = toPosixPath(
        join(plugin.marketplace, plugin.name, plugin.version, relativePath),
      );
      assets[`${seaOfficialPluginAssetPrefix}${assetPath}`] = sourcePath;
      const file = {
        mode: modeForSeedFile(relativePath, sourceStats.mode),
        path: toPosixPath(relativePath),
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
      pluginFiles.push(file);
      files.push({
        ...file,
        plugin: plugin.name,
      });
    }

    pluginFiles.sort((left, right) => left.path.localeCompare(right.path));
    plugins.push({
      files: pluginFiles,
      marketplace: plugin.marketplace,
      name: plugin.name,
      version: plugin.version,
    });
  }

  plugins.sort((left, right) => left.name.localeCompare(right.name));
  const manifestHash = createHash("sha256")
    .update(
      JSON.stringify(
        plugins.map((plugin) => [
          plugin.marketplace,
          plugin.name,
          plugin.version,
          plugin.files.map(({ path, sha256, mode }) => [path, sha256, modeForSeedFile(path, mode)]),
        ]),
      ),
    )
    .digest("hex");
  const manifest = {
    hash: manifestHash,
    plugins,
    version: 1,
  };
  const manifestPath = resolve(stagingDirectory, "official-plugins-manifest.json");
  await mkdir(stagingDirectory, {
    recursive: true,
  });
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  assets[seaOfficialPluginManifestAssetKey] = manifestPath;

  return {
    assets,
    manifest,
  };
};

function assertPluginRoot(pluginRoot, plugin) {
  // LEGACY COMPAT: pre-rename plugin trees still carry the old marker directory.
  if (![".spark-plugin", ".forge-plugin"].some((marker) => existsSync(join(pluginRoot, marker, "plugin.json")))) {
    throw new Error(`Missing ${plugin.name} plugin manifest at ${pluginRoot}`);
  }
}

function assertPluginRequiredSeedAssets(pluginRoot, plugin) {
  for (const relativePath of plugin.requiredSeedPaths ?? []) {
    const assetPath = join(pluginRoot, ...relativePath.split("/"));
    if (!existsSync(assetPath)) {
      throw new Error(`Missing ${plugin.name} required seed asset at ${assetPath}`);
    }
  }
}

function assertPluginRuntime(pluginRoot, plugin) {
  for (const relativePath of plugin.requiredRuntimePaths ?? ["dist/mcp/server.js"]) {
    const runtimePath = join(pluginRoot, ...relativePath.split("/"));
    if (!existsSync(runtimePath)) {
      const assetKind = relativePath === "dist/mcp/server.js" ? "MCP runtime" : "runtime asset";
      throw new Error(
        `Missing ${plugin.name} ${assetKind} at ${runtimePath}. ` +
          `Run \`pnpm --filter ${plugin.packageName} build\` before \`pnpm sea\`.`,
      );
    }
  }
}

async function* walkFiles(directory) {
  const entries = await readdir(directory, {
    withFileTypes: true,
  });

  for (const entry of entries) {
    if (shouldSkipDirectory(entry.name)) continue;
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(fullPath);
      continue;
    }
    if (entry.isFile()) {
      yield fullPath;
    }
  }
}

const shouldSkipDirectory = (name) =>
  name === "node_modules" ||
  name === ".turbo" ||
  name === "coverage" ||
  name === ".venv" ||
  name === "__pycache__";

const includedTopLevelPaths = new Set([
  ".mcp.json",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker.
  ".forge-plugin",
  "README.md",
  // SEA asset collection used to allow only skills/commands, leaving the judge subagent of document-skills out of the executable.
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

const shouldIncludePluginFile = (relativePath) => {
  const segments = relativePath.split(sep);
  if (segments.includes(".DS_Store") || segments.some((segment) => segment.endsWith(".pyc"))) {
    return false;
  }
  const [topLevel] = relativePath.split(sep);
  return topLevel !== undefined && includedTopLevelPaths.has(topLevel);
};

const toPosixPath = (value) => value.split(sep).join("/");

const modeForSeedFile = (filePath, sourceMode) => {
  if (sourceMode !== undefined && (sourceMode & 0o111) !== 0) return 0o755;

  const normalizedPath = toPosixPath(filePath);
  if (/(?:^|\/)dist\/mcp\/server\.js$/i.test(normalizedPath)) return 0o755;
  if (/^hooks\//u.test(normalizedPath) && !/\.(json|md|txt)$/iu.test(normalizedPath)) {
    return 0o755;
  }

  return 0o644;
};
