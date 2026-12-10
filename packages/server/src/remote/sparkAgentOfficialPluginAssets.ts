import { posix } from "node:path";

export const REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME = "packages";

export const REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES = [
  "android-emulator-plugin",
  "browser-use-plugin",
  "spark-cua-plugin",
  "documents-plugin",
  "pdf-plugin",
  "presentations-plugin",
  "spreadsheets-plugin",
  "image-search-plugin",
  "ios-simulator-plugin",
  "restore-legacy-sessions-plugin",
  "skill-creator-plugin",
  "plugin-creator-plugin",
  "forge-guide-plugin",
  "visualize-plugin",
  "design-plugin",
] as const;

export const REMOTE_AGENT_OFFICIAL_PLUGIN_INCLUDED_TOP_LEVEL_PATHS = [
  ".mcp.json",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker; keep copying it so old remotes keep working.
  ".forge-plugin",
  "README.md",
  // dev-mode remote plugin copying uses its own allowlist; missing agents would silently lose sub-agents on the remote only.
  "agents",
  "commands",
  "dist",
  "docs",
  "hooks",
  "output-styles",
  "package.json",
  // Browser bootstrap dynamically imports scripts/browser-client.mjs from the plugin root.
  // if a dev-mode SSH deploy misses scripts, you get a half-built state: the MCP server started but the browser binding cannot initialize.
  "scripts",
  "skills",
  "templates",
] as const;

const officeInvocationPaths = [
  "scripts/spark_libreoffice.py",
  "scripts/libreoffice-profile/user/registrymodifications.xcu",
  "scripts/libreoffice-profile/user/basic/script.xlc",
  "scripts/libreoffice-profile/user/basic/dialog.xlc",
  "scripts/libreoffice-profile/user/basic/Standard/script.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/dialog.xlb",
  "scripts/libreoffice-profile/user/basic/Standard/Spark.xba",
] as const;

export const REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS = [
  // workflow skills have moved out of the plugin; remote reuse must still check this Agent-required asset list.
  "bundled-skills/skills/dynamic-workflows/SKILL.md",
  "bundled-skills/skills/dynamic-workflows/patterns.md",
  "bundled-skills/skills/dynamic-workflows/examples.md",
  ...REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES.map(
    (packageName) => `${packageName}/.spark-plugin/plugin.json`,
  ),
  // validating only the Browser Use manifest would misjudge a broken directory that has "just the plugin shell"
  // as reusable. Production remote, dev-mode remote and release-source validation share this required-asset contract.
  //
  // this list may only name assets browser-use **produces itself**. After the node_repl host was extracted into @spark/node-repl-host,
  // browser-use no longer produces dist/mcp/server.js;
  // an entry here pointing at a nonexistent file makes remote asset validation report a miss against a ghost path.
  // remote workspaces currently do not carry Browser Use / Computer Use, so the host runtime is not in this remote contract -
  // to support remote bua/cua, add node-repl-host to PACKAGE_NAMES above and declare its
  // dist/mcp/server.js here, instead of hanging the host artifact back under browser-use's name.
  "visualize-plugin/skills/visualize/SKILL.md",
  "visualize-plugin/skills/visualize/references/api.md",
  "visualize-plugin/skills/visualize/references/styles.md",
  "visualize-plugin/skills/visualize/tweak.md",
  "visualize-plugin/skills/visualize/LICENSE.md",
  "visualize-plugin/skills/visualize/scripts/render.py",
  "visualize-plugin/skills/visualize/assets/visualize.css",
  "visualize-plugin/skills/visualize/assets/visualize.html",
  "visualize-plugin/skills/visualize/assets/calendar.js",
  "visualize-plugin/skills/visualize/assets/runtime-manifest.json",
  "visualize-plugin/skills/visualize/scripts/vendor.py",
  "visualize-plugin/skills/visualize/assets/vendor/manifest.json",
  "visualize-plugin/skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js",
  "visualize-plugin/skills/visualize/assets/vendor/floating-ui-core-1.7.3.min.js.LICENSE",
  "visualize-plugin/skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js",
  "visualize-plugin/skills/visualize/assets/vendor/floating-ui-dom-1.7.4.min.js.LICENSE",
  "visualize-plugin/skills/visualize/assets/vendor/lucide-1.17.0.js",
  "visualize-plugin/skills/visualize/assets/vendor/lucide-1.17.0.js.LICENSE",
  "visualize-plugin/skills/visualize/assets/vendor/d3-7.9.0.min.js",
  "visualize-plugin/skills/visualize/assets/vendor/d3-7.9.0.min.js.LICENSE",
  "visualize-plugin/skills/visualize/assets/standalone-host-bridge.js",
  "visualize-plugin/skills/visualize/assets/standalone-shell.js",
  "visualize-plugin/skills/visualize/widgets/calendar.md",
  "visualize-plugin/skills/visualize/examples/calendar.html",
  "browser-use-plugin/docs/api.json",
  "browser-use-plugin/docs/documents.json",
  "browser-use-plugin/docs/overview.md",
  // if the remote cache lacks the recording body, documents.json would still wrongly announce that lookup as usable.
  "browser-use-plugin/docs/recording.md",
  "browser-use-plugin/docs/workflow.md",
  "browser-use-plugin/scripts/browser-client.mjs",
  "browser-use-plugin/skills/control-browser/SKILL.md",
  "browser-use-plugin/skills/web-gui-tester/SKILL.md",
  // Fix rationale: validating only the manifest cannot detect a docs plugin missing its skill body.
  // since 0.2.0 the docs plugin ships a viewer panel, so the remote must also have the server and panel assets built by office-runtime.
  "image-search-plugin/.mcp.json",
  ...["documents", "pdf", "presentations", "spreadsheets"].flatMap((name) =>
    officeInvocationPaths.map((path) => `${name}-plugin/${path}`),
  ),
  "documents-plugin/skills/docx/SKILL.md",
  "documents-plugin/skills/docx-viewer/SKILL.md",
  "documents-plugin/dist/server.mjs",
  "documents-plugin/dist/ui/assets.json",
  "documents-plugin/dist/ui/panel.html",
  "pdf-plugin/skills/pdf/SKILL.md",
  "pdf-plugin/skills/pdf-viewer/SKILL.md",
  "pdf-plugin/dist/server.mjs",
  "pdf-plugin/dist/ui/assets.json",
  "pdf-plugin/dist/ui/panel.html",
  "presentations-plugin/skills/pptx/SKILL.md",
  "presentations-plugin/skills/pptx-viewer/SKILL.md",
  "presentations-plugin/dist/server.mjs",
  "presentations-plugin/dist/ui/assets.json",
  "presentations-plugin/dist/ui/panel.html",
  "spreadsheets-plugin/skills/xlsx/SKILL.md",
  "spreadsheets-plugin/skills/xlsx-viewer/SKILL.md",
  "spreadsheets-plugin/dist/server.mjs",
  "spreadsheets-plugin/dist/ui/assets.json",
  "spreadsheets-plugin/dist/ui/panel.html",
  // design lists every locally required seed path (bootstrap OFFICIAL_DESIGN_REQUIRED_SEED_PATHS, mechanically cross-checked in server/test),
  // unlike other plugins that list only sentinels: the hook exits silently when SKILL.md is missing, and rule files and scripts are read/executed on demand - any one missing fails only inside the session.
  "design-plugin/skills/design/SKILL.md",
  "design-plugin/skills/design/references/app.md",
  "design-plugin/skills/design/references/catalog.md",
  "design-plugin/skills/design/references/check.md",
  "design-plugin/skills/design/references/create.md",
  "design-plugin/skills/design/references/deck.md",
  "design-plugin/skills/design/references/design-system.md",
  "design-plugin/skills/design/references/image.md",
  "design-plugin/skills/design/references/interact.md",
  "design-plugin/skills/design/references/motion.md",
  "design-plugin/skills/design/references/page.md",
  "design-plugin/skills/design/references/redesign.md",
  "design-plugin/skills/design/scripts/adapt-canvas.mjs",
  "design-plugin/skills/design/scripts/audit-page.js",
  "design-plugin/skills/design/scripts/audit.mjs",
  "design-plugin/skills/design/scripts/design-lint.mjs",
  "design-plugin/skills/design/scripts/design-tokens.mjs",
  "design-plugin/skills/design/scripts/import-design-system.mjs",
  "design-plugin/skills/design/scripts/probe.js",
  "design-plugin/hooks/hooks.json",
  "design-plugin/hooks/run-hook.cmd",
  "design-plugin/hooks/design-rules",
  "spark-cua-plugin/docs/computer-use.md",
  "spark-cua-plugin/scripts/computer-use-client.mjs",
  "spark-cua-plugin/skills/computer-use/SKILL.md",
] as const;

export function buildRemoteAgentOfficialPluginDir(remoteProviderDir: string): string {
  return posix.join(remoteProviderDir, REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME);
}

export function buildRemoteAgentOfficialPluginSourceRelativePath(params: {
  runtimeResourceDir: string;
  platformArch: string;
}): string {
  return posix.join(
    params.runtimeResourceDir,
    params.platformArch,
    REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME,
  );
}

export function buildRemoteAgentOfficialPluginRequiredPaths(remoteProviderDir: string): string[] {
  const remoteOfficialPluginDir = buildRemoteAgentOfficialPluginDir(remoteProviderDir);
  return REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.map((relativePath) =>
    posix.join(remoteOfficialPluginDir, relativePath),
  );
}
