import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SparkPluginInfo } from "@spark/shared";
import { clearAppData, getE2EAppDataPaths, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  addMarketplaceSourceThroughAgent,
  getPluginList,
  getPluginOverview,
  installMarketplacePluginThroughAgent,
  requirePluginManualReview,
  updateMarketplaceThroughAgent,
} from "#e2e/helpers/plugin-management-lifecycle";

const CLAUDE_MARKETPLACE_ID = "claude-plugins-official";
const CLAUDE_HTTP_PLUGIN_NAME = "aikido";
const CLAUDE_HTTP_PLUGIN_ID = `${CLAUDE_HTTP_PLUGIN_NAME}@${CLAUDE_MARKETPLACE_ID}`;
const NON_GITHUB_GIT_PROBE = "https://gitlab.example.invalid/e2e/no-git-plugin.git";
const REAL_HTTP_INSTALL_TIMEOUT_MS = 600_000;

describe("PLM-LC-011 Desktop real Claude plugin HTTP install without Git", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("Git 不可用时通过 GitHub Archive 刷新 Claude Marketplace 并安装真实插件", async function () {
    this.timeout(REAL_HTTP_INSTALL_TIMEOUT_MS);
    requirePluginManualReview();
    // WebDriver's executeAsync defaults to 30 seconds; the real public download is done by the Agent, and the Renderer bridge is only
    // waiting for the RPC result, so the test budget must cover the production HTTP client's 180-second per-request cap.
    await browser.setTimeout({ script: REAL_HTTP_INSTALL_TIMEOUT_MS });

    // A global empty draft mounts no workspace App, so the old test action does not exist; enter a project draft first.
    await waitForWorkspaceApp(getE2EAppDataPaths().workspace, 45000);
    await startDraftFromProject(getE2EAppDataPaths().workspace);
    const gitBinary = await browser.electron.execute(() => process.env.SPARK_GIT_BINARY ?? "");
    expect(gitBinary).toContain("missing-bin");
    expect(existsSync(gitBinary)).toBe(false);

    // First run a non-GitHub source that must depend on Git: only when the Agent truly gets missing binary does it return
    // plugin_git_unavailable. That way a later success cannot be misjudged as an Archive success from Git installed on the dev machine.
    let probeFailure = "";
    try {
      await addMarketplaceSourceThroughAgent(NON_GITHUB_GIT_PROBE);
    } catch (error) {
      // The mutation's error diagnostic is raised as an exception across the RPC boundary; here verify the actionable
      // hint the user actually sees, while proving the later Archive success did not secretly use the dev machine's Git.
      probeFailure = error instanceof Error ? error.message : String(error);
    }
    expect(probeFailure).toContain("git is unavailable on this Agent Host");

    // Goes through the real service chain: Renderer test bridge -> Host -> Agent Protocol. A public archive can take
    // minutes under the capture proxy, so the render noise of 278 store cards and third-party icons is not stacked on.
    const refresh = await updateMarketplaceThroughAgent(CLAUDE_MARKETPLACE_ID);
    expect(refresh.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ severity: "error" })]),
    );

    const before = await getPluginOverview();
    expect(before.marketplaces.find((item) => item.id === CLAUDE_MARKETPLACE_ID)).toMatchObject({
      id: CLAUDE_MARKETPLACE_ID,
    });
    expect(
      before.availablePlugins.find((plugin) => plugin.id === CLAUDE_HTTP_PLUGIN_ID),
    ).toMatchObject({
      installed: false,
      marketplace: CLAUDE_MARKETPLACE_ID,
      name: CLAUDE_HTTP_PLUGIN_NAME,
    });

    const install = await installMarketplacePluginThroughAgent(
      CLAUDE_HTTP_PLUGIN_NAME,
      CLAUDE_MARKETPLACE_ID,
    );
    expect(install.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ severity: "error" })]),
    );
    expect(install.installedPlugins).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: CLAUDE_HTTP_PLUGIN_ID })]),
    );

    const pluginStorageRoot = join(getE2EAppDataPaths().storageRoot, "cli", "plugins");
    const installed = readInstalledRecord(pluginStorageRoot);
    expect(installed.source).toMatchObject({
      source: "url",
      url: "https://github.com/AikidoSec/aikido-claude-plugin.git",
    });
    expect(installed.source?.sha ?? "").toMatch(/^[a-f0-9]{40}$/u);
    expect(existsSync(join(installed.installPath, ".claude-plugin", "plugin.json"))).toBe(true);

    const marketplaceRoot = join(pluginStorageRoot, "marketplaces", CLAUDE_MARKETPLACE_ID);
    // `git clone` carries `.git`; GitHub Archive does not. Neither cache having `.git` is out-of-process evidence.
    expect(existsSync(join(marketplaceRoot, ".git"))).toBe(false);
    expect(existsSync(join(installed.installPath, ".git"))).toBe(false);

    const plugin = (await getPluginList()).plugins.find(
      (item) => item.id === CLAUDE_HTTP_PLUGIN_ID,
    );
    expect(plugin).toMatchObject({
      enabled: true,
      rootPath: installed.installPath,
      version: installed.version,
    });
    expect(componentNames(plugin, "mcp")).not.toHaveLength(0);
  });
});

function readInstalledRecord(pluginStorageRoot: string): {
  installPath: string;
  source?: { sha?: string; source?: string; url?: string };
  version: string;
} {
  const state = JSON.parse(
    readFileSync(join(pluginStorageRoot, "installed_plugins.json"), "utf-8"),
  ) as {
    plugins?: Array<{
      id?: string;
      installPath?: string;
      source?: { sha?: string; source?: string; url?: string };
      version?: string;
    }>;
  };
  const record = state.plugins?.find((plugin) => plugin.id === CLAUDE_HTTP_PLUGIN_ID);
  if (!record?.installPath || !record.version) {
    throw new Error(`Installed record missing for ${CLAUDE_HTTP_PLUGIN_ID}`);
  }
  return {
    installPath: record.installPath,
    ...(record.source ? { source: record.source } : {}),
    version: record.version,
  };
}

function componentNames(plugin: SparkPluginInfo | undefined, kind: "mcp"): string[] {
  return (
    plugin?.components?.find((group) => group.kind === kind)?.items.map((item) => item.name) ?? []
  );
}
