import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  clearAppData,
  getE2EAppDataPaths,
  waitForDefaultWorkspaceReady,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import {
  addMarketplaceSourceThroughAgent,
  clickPluginControl,
  createPluginLifecycleFixture,
  getPluginList,
  getPluginOverview,
  hasPluginControl,
  installPluginThroughUi,
  openPluginCard,
  openPluginSettings,
  PLUGIN_LIFECYCLE_ID,
  PLUGIN_LIFECYCLE_MARKETPLACE_ID,
  pluginStoragePath,
  setPluginEnabledThroughUi,
  waitForPluginCard,
  waitForPluginControl,
  waitUntilPluginOverview,
} from "#e2e/helpers/plugin-management-lifecycle";

describe("WPL-009 Global Plugin Marketplace install E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("keeps marketplace and installation in User inventory while Workspace stays config-only", async function () {
    this.timeout(300000);

    const fixture = await createPluginLifecycleFixture("1.0.0");
    const { storageRoot, workspace } = getE2EAppDataPaths();
    const workspaceConfigPath = join(workspace, ".spark", "config.json");
    const userConfigPath = join(storageRoot, "cli", "config.json");
    const knownMarketplacesPath = pluginStoragePath("known_marketplaces.json");
    const marketplaceCachePath = pluginStoragePath("marketplaces", PLUGIN_LIFECYCLE_MARKETPLACE_ID);

    await waitForDefaultWorkspaceReady();
    // The plugin bridge is registered by the workspace App, and one cannot wait for it to appear in a global unclassified draft.
    await waitForWorkspaceApp(workspace, 45000);
    await startDraftFromProject(workspace);
    await addMarketplaceSourceThroughAgent(fixture.marketplaceRoot);
    await waitUntilPluginOverview(
      (overview) => overview.availablePlugins.some((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID),
      "Global marketplace fixture did not become available",
      60000,
    );

    expect(await readFile(knownMarketplacesPath, "utf8")).toContain(
      PLUGIN_LIFECYCLE_MARKETPLACE_ID,
    );
    expect(existsSync(marketplaceCachePath)).toBe(true);
    expect((await getPluginOverview(workspace, "user")).marketplaces).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: PLUGIN_LIFECYCLE_MARKETPLACE_ID })]),
    );

    // The Marketplace opens only from the global entry; the page itself has no scope or options config controls; uninstalled items show no enable/disable switch.
    await openPluginSettings();
    expect(await hasPluginControl("plugin-store-scope-trigger")).toBe(false);
    expect(await hasPluginControl("plugin-store-config")).toBe(false);
    await clickPluginControl("plugin-store-segment-personal");
    await waitForPluginCard(PLUGIN_LIFECYCLE_ID);
    expect(
      await hasPluginControl("plugin-store-enabled-switch", { pluginId: PLUGIN_LIFECYCLE_ID }),
    ).toBe(false);
    await openPluginCard(PLUGIN_LIFECYCLE_ID);
    await installPluginThroughUi(PLUGIN_LIFECYCLE_ID);

    // Regression: the project-context marketplace switch once wrote a Workspace override, and a new draft directory of "no project specified" does not inherit that override.
    // Marketplace enable/disable must write User; after re-enabling, the assertion below requires that Workspace has no enabled entry and the source is user.
    await clickPluginControl("plugin-store-detail-back");
    await waitForPluginControl("plugin-store-enabled-switch", { pluginId: PLUGIN_LIFECYCLE_ID });
    await setPluginEnabledThroughUi(PLUGIN_LIFECYCLE_ID, false, "market", workspace);
    const disabledUserConfig = JSON.parse(await readFile(userConfigPath, "utf8")) as {
      plugins?: { enabledPlugins?: Record<string, boolean> };
    };
    expect(disabledUserConfig.plugins?.enabledPlugins?.[PLUGIN_LIFECYCLE_ID]).toBe(false);
    await setPluginEnabledThroughUi(PLUGIN_LIFECYCLE_ID, true, "market", workspace);

    const userConfig = JSON.parse(await readFile(userConfigPath, "utf8")) as {
      plugins?: {
        enabledPlugins?: Record<string, boolean>;
        options?: Record<string, Record<string, unknown>>;
      };
    };
    expect(userConfig.plugins?.enabledPlugins?.[PLUGIN_LIFECYCLE_ID]).toBe(true);
    expect(userConfig.plugins?.options?.[PLUGIN_LIFECYCLE_ID]).toBeUndefined();

    const workspaceConfig = existsSync(workspaceConfigPath)
      ? (JSON.parse(await readFile(workspaceConfigPath, "utf8")) as {
          plugins?: {
            extraKnownMarketplaces?: Record<string, unknown>;
            enabledPlugins?: Record<string, boolean>;
            options?: Record<string, Record<string, unknown>>;
          };
        })
      : {};
    expect(workspaceConfig.plugins?.extraKnownMarketplaces).toBeUndefined();
    expect(workspaceConfig.plugins?.enabledPlugins?.[PLUGIN_LIFECYCLE_ID]).toBeUndefined();
    expect(workspaceConfig.plugins?.options?.[PLUGIN_LIFECYCLE_ID]).toBeUndefined();

    const workspaceProjection = (
      await getPluginList(workspace, undefined, "workspace")
    ).plugins.find((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID);
    const userProjection = (await getPluginList(workspace, undefined, "user")).plugins.find(
      (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID,
    );
    expect(workspaceProjection).toMatchObject({ enabled: true, enabledSource: "user" });
    expect(userProjection).toMatchObject({ enabled: true, enabledSource: "user" });
  });
});
