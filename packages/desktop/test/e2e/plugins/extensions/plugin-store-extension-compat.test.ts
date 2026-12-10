import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SparkPluginsOverviewResult } from "@spark/shared";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  addMarketplaceSourceThroughAgent,
  capturePluginManualReview,
  clickPluginControl,
  getPluginControlText,
  getPluginOverview,
  hasPluginControl,
  installMarketplacePluginThroughAgent,
  installPluginThroughUi,
  openManageView,
  openPluginCard,
  openPluginSettings,
  requirePluginManualReview,
  selectPluginSettingsScope,
  setPluginPresentation,
  waitForPluginCard,
  waitForPluginControl,
  waitUntilPluginOverview,
} from "#e2e/helpers/plugin-management-lifecycle";

// PLM-EXT-STORE (docs/plugins/plugin-publishing.md §4.3-4.4): the store blocks incompatible extension plugins by plugin API version,
// and the details page shows 「含常驻代码」 ("Contains resident code") and the requested permissions before install. The local market has four plugins:
// - ok: engines ^1.4.0 (the App's EXTENSION_API_VERSION is 1.4.0), requests full access and system notifications, installable;
// - future: engines ^99.0.0, the store shows 「需要更新 Spark」 ("Update Spark required"), not installable;
// - installed: install the compatible 1.0.0 first, then the catalog moves to the incompatible 2.0.0: no update is shown, and 「全部更新」 ("Update all") skips it;
// - plain: no extension; install and update behavior unchanged.
const CASE_ID = "PLM-EXT-STORE";
const MARKET = "e2e-ext-compat-market";
const OK = `e2e-ext-compat-ok@${MARKET}`;
const FUTURE = `e2e-ext-compat-future@${MARKET}`;
const INSTALLED_NAME = "e2e-ext-compat-installed";
const INSTALLED = `${INSTALLED_NAME}@${MARKET}`;
const PLAIN_NAME = "e2e-ext-compat-plain";
const PLAIN = `${PLAIN_NAME}@${MARKET}`;
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-store-extension-compat/store-market",
);

interface InstallButtonState {
  disabled: boolean;
  blocked: string | null;
  text: string;
}

/** The install button currently shown (the list card or the details page's main button; only one shows at a time). */
async function readInstallButton(pluginId: string): Promise<InstallButtonState | null> {
  return browser.execute((id) => {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="plugin-store-install"]'),
    ).find(
      (candidate) =>
        candidate.dataset.pluginId === id && candidate.getBoundingClientRect().height > 0,
    );
    if (!button) return null;
    return {
      disabled: button.disabled,
      blocked: button.dataset.installBlocked ?? null,
      text: button.textContent?.trim() ?? "",
    };
  }, pluginId);
}

/** The details page's 「含常驻代码」 ("Contains resident code") section: one row per level, full access on its own row. */
async function readExtensionNotice(pluginId: string) {
  return browser.execute((id) => {
    const section = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="plugin-store-extension-notice"]'),
    ).find((candidate) => candidate.dataset.pluginId === id);
    if (!section) return null;
    const grants = Array.from(
      section.querySelectorAll<HTMLElement>('[data-testid="plugin-store-extension-grant"]'),
    ).map((row) => ({ grant: row.dataset.grant ?? "", text: row.textContent?.trim() ?? "" }));
    return {
      text: section.textContent ?? "",
      grants,
      fullAccess:
        section
          .querySelector<HTMLElement>('[data-testid="plugin-store-extension-full-access"]')
          ?.textContent?.trim() ?? null,
      noGrants: Boolean(section.querySelector('[data-testid="plugin-store-extension-no-grants"]')),
    };
  }, pluginId);
}

/**
 * Wait for the top bar refresh to truly finish. Refresh = updateMarketplace(null), re-pulling every market in order, and the store reloads the list only after the whole operation ends;
 * when the test machine's outbound network is very slow, the default public plugin market takes the full 30 seconds to abort (adapters/plugins/marketplace.ts's
 * CLAUDE_MARKETPLACE_REFRESH_TIMEOUT_MS). The CLI overview already changes after the local market updates,
 * so waiting up to 30 seconds for the badge would nearly coincide with those 30 seconds (runtime logs: the refresh returned about 100ms after the wait timed out).
 * The button is disabled while refreshing; use that as the observable end signal, then wait for the badge to render.
 */
async function waitForStoreRefreshSettled(): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-testid="plugin-store-refresh"]',
        );
        return button !== null && !button.disabled;
      }),
    {
      timeout: 120000,
      interval: 200,
      timeoutMsg: "the store refresh button should be enabled again after the refresh finishes",
    },
  );
}

async function backToStoreList(): Promise<void> {
  await clickPluginControl("plugin-store-detail-back");
  await waitForPluginControl("plugin-store-list");
}

/** Both the catalog and the plugin package move to 2.0.0; installed's new version requires ^99.0.0. What changes is the source directory used when adding the market, re-copied on manual refresh. */
async function bumpCatalog(market: string): Promise<void> {
  const catalogPath = join(market, ".claude-plugin", "marketplace.json");
  const catalog = JSON.parse(await readFile(catalogPath, "utf8")) as {
    plugins: Array<Record<string, unknown>>;
  };
  for (const entry of catalog.plugins) {
    if (entry.name !== INSTALLED_NAME && entry.name !== PLAIN_NAME) continue;
    entry.version = "2.0.0";
    if (entry.name === INSTALLED_NAME) {
      entry.extensionSummary = { engines: { zcode: "^99.0.0" }, grants: [] };
    }
    const manifestPath = join(
      market,
      "plugins",
      String(entry.name),
      ".zcode-plugin",
      "plugin.json",
    );
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;
    manifest.version = "2.0.0";
    if (entry.name === INSTALLED_NAME) manifest.extension = { engines: { zcode: "^99.0.0" } };
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);
}

function findAvailable(overview: SparkPluginsOverviewResult, id: string) {
  return overview.availablePlugins.find((plugin) => plugin.id === id);
}

function findInstalled(overview: SparkPluginsOverviewResult, id: string) {
  return overview.installedPlugins.find((plugin) => plugin.id === id);
}

const screenshots: string[] = [];

/** The list and the two details pages: one set each in Chinese light and English dark. */
async function captureStoreViews(label: "zh-CN-zai-light" | "en-US-zai-dark"): Promise<void> {
  await waitForPluginCard(FUTURE);
  screenshots.push(await capturePluginManualReview(CASE_ID, `store-list-${label}`));
  await openPluginCard(FUTURE);
  await waitForPluginControl("plugin-store-extension-incompatible", { pluginId: FUTURE });
  screenshots.push(await capturePluginManualReview(CASE_ID, `future-detail-${label}`));
  await backToStoreList();
  await openPluginCard(OK);
  await waitForPluginControl("plugin-store-extension-notice", { pluginId: OK });
  screenshots.push(await capturePluginManualReview(CASE_ID, `compatible-detail-${label}`));
  await backToStoreList();
}

describe("PLM-EXT-STORE 商店按插件 API 版本挡住不兼容的扩展插件", () => {
  after(async () => {
    const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR;
    if (artifactDir) {
      await writeFile(
        join(artifactDir, "plm-ext-store-evidence.json"),
        JSON.stringify({ screenshots }, null, 2),
      ).catch(() => {});
    }
    await clearAppData();
  });

  it("不兼容不能装、安装前显示扩展信息、不兼容的新版不提示更新", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    const { homeDir } = getE2EAppDataPaths();
    const market = join(homeDir, "fixtures", "ext-store-compat", "store-market");
    await mkdir(market, { recursive: true });
    await cp(FIXTURE_ROOT, market, { recursive: true, force: true });
    await addMarketplaceSourceThroughAgent(market);
    await waitUntilPluginOverview(
      (overview) =>
        [OK, FUTURE, INSTALLED, PLAIN].every((id) => findAvailable(overview, id) !== undefined),
      "the local market should list all four plugins",
      60000,
    );
    await installMarketplacePluginThroughAgent(INSTALLED_NAME, MARKET);

    // services asks for the extension summary only after reading the CLI's capability bits (§4.3); plugins without an extension carry none, and componentTypes passes extension through.
    const initial = await getPluginOverview();
    expect(findAvailable(initial, OK)?.listing?.extensionSummary).toEqual({
      engines: { zcode: "^1.4.0" },
      grants: ["sessions.fullAccess", "notifications"],
    });
    expect(findAvailable(initial, OK)?.componentTypes).toContain("extension");
    expect(findAvailable(initial, FUTURE)?.listing?.extensionSummary?.engines.zcode).toBe(
      "^99.0.0",
    );
    expect(findAvailable(initial, PLAIN)?.listing?.extensionSummary).toBeUndefined();
    expect(findAvailable(initial, PLAIN)?.componentTypes ?? []).not.toContain("extension");

    // (a) List: the incompatible plugin's button is an unclickable 「需要更新 Spark」 ("Update Spark required"); the compatible and plain ones show 「安装」 ("Install") as usual.
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await openPluginSettings();
    await clickPluginControl("plugin-store-segment-personal");
    await waitForPluginCard(FUTURE);
    expect(await readInstallButton(FUTURE)).toEqual({
      disabled: true,
      blocked: "requires-update",
      text: "需要更新 ZCode",
    });
    expect(await readInstallButton(OK)).toEqual({ disabled: false, blocked: null, text: "安装" });
    expect(await readInstallButton(PLAIN)).toEqual({
      disabled: false,
      blocked: null,
      text: "安装",
    });

    // (b) Incompatible plugin's details page: the button is unclickable with a note under the summary; it still shows the resident-code section and requested permissions.
    await openPluginCard(FUTURE);
    expect(await readInstallButton(FUTURE)).toMatchObject({
      disabled: true,
      blocked: "requires-update",
    });
    expect(
      await getPluginControlText("plugin-store-extension-incompatible", { pluginId: FUTURE }),
    ).toContain("更新 ZCode");
    const futureNotice = await readExtensionNotice(FUTURE);
    expect(futureNotice?.text).toContain("含常驻代码");
    expect(futureNotice?.grants).toEqual([{ grant: "sessions.read", text: "读取会话" }]);
    expect(futureNotice?.fullAccess).toBeNull();
    await backToStoreList();

    // (c) Compatible plugin's details page: levels listed by the grant dialog's level names, with full access on its own row spelling out what it means.
    await openPluginCard(OK);
    expect(await hasPluginControl("plugin-store-extension-incompatible", { pluginId: OK })).toBe(
      false,
    );
    const okNotice = await readExtensionNotice(OK);
    expect(okNotice?.text).toContain("含常驻代码");
    expect(okNotice?.grants).toEqual([
      { grant: "sessions.fullAccess", text: "读写会话（含完全访问）" },
      { grant: "notifications", text: "发送系统通知" },
    ]);
    expect(okNotice?.fullAccess).toMatch(/^完全访问：/);
    expect(okNotice?.noGrants).toBe(false);
    await backToStoreList();

    // (d) Plain plugin: the details page has no extension information.
    await openPluginCard(PLAIN);
    expect(await readExtensionNotice(PLAIN)).toBeNull();
    await backToStoreList();

    await captureStoreViews("zh-CN-zai-light");
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await captureStoreViews("en-US-zai-dark");
    await openPluginCard(FUTURE);
    expect(await readInstallButton(FUTURE)).toMatchObject({
      disabled: true,
      text: "Requires newer ZCode",
    });
    expect((await readExtensionNotice(FUTURE))?.text).toContain("Includes resident code");
    await backToStoreList();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (e) The compatible and plain plugins install from the store as usual; once installed, the details page switches to the "Permissions" section and the pre-install notes disappear.
    await openPluginCard(OK);
    await installPluginThroughUi(OK);
    await waitUntilPluginOverview(
      (overview) => findInstalled(overview, OK) !== undefined,
      "the compatible extension plugin should install",
      60000,
    );
    await browser.waitUntil(
      async () => !(await hasPluginControl("plugin-store-extension-notice", { pluginId: OK })),
      { timeout: 15000, timeoutMsg: "the pre-install notice should leave after install" },
    );
    await backToStoreList();
    await openPluginCard(PLAIN);
    await installPluginThroughUi(PLAIN);
    await waitUntilPluginOverview(
      (overview) => findInstalled(overview, PLAIN) !== undefined,
      "the plain plugin should install",
      60000,
    );
    await backToStoreList();

    // (f) Catalog upgrade: installed's new version requires ^99.0.0, plain's new version is plain. The CLI reports update-available for both.
    await bumpCatalog(market);
    await clickPluginControl("plugin-store-refresh");
    await waitUntilPluginOverview(
      (overview) =>
        findInstalled(overview, INSTALLED)?.updateStatus === "update-available" &&
        findInstalled(overview, INSTALLED)?.listing?.extensionSummary?.engines.zcode ===
          "^99.0.0" &&
        findInstalled(overview, PLAIN)?.updateStatus === "update-available",
      "both installed plugins should report a newer catalog version",
      60000,
    );
    await waitForStoreRefreshSettled();
    // The App filters by compatibility before showing: plain has 「可更新」 ("Update available"), installed has no badge and no update button.
    await waitForPluginControl("plugin-store-update-badge", { pluginId: PLAIN }, 30000);
    expect(await hasPluginControl("plugin-store-card-update", { pluginId: PLAIN })).toBe(true);
    expect(await hasPluginControl("plugin-store-update-badge", { pluginId: INSTALLED })).toBe(
      false,
    );
    expect(await hasPluginControl("plugin-store-card-update", { pluginId: INSTALLED })).toBe(false);
    // After a refresh the personal section may also list other markets: scroll the local market's card into view before the screenshot.
    await browser.execute((id) => {
      document
        .querySelector<HTMLElement>(`[data-testid="plugin-store-card"][data-plugin-id="${id}"]`)
        ?.scrollIntoView({ block: "center" });
    }, PLAIN);
    screenshots.push(await capturePluginManualReview(CASE_ID, "updates-zh-CN-zai-light"));
    await openPluginCard(INSTALLED);
    expect(await hasPluginControl("plugin-store-card-update", { pluginId: INSTALLED })).toBe(false);
    expect(await hasPluginControl("plugin-store-detail-update")).toBe(false);
    await backToStoreList();

    // (g) 「全部更新」 ("Update all") only covers plain; after it runs, installed is still 1.0.0 and stays enabled as usual.
    await openManageView();
    await selectPluginSettingsScope("user");
    await waitForPluginControl("plugin-settings-update-all");
    expect(await getPluginControlText("plugin-settings-update-all")).toContain("（1）");
    screenshots.push(await capturePluginManualReview(CASE_ID, "update-all-zh-CN-zai-light"));
    await clickPluginControl("plugin-settings-update-all");
    await waitUntilPluginOverview(
      (overview) => findInstalled(overview, PLAIN)?.version === "2.0.0",
      "update-all should update the plain plugin",
      60000,
    );
    await browser.waitUntil(async () => !(await hasPluginControl("plugin-settings-update-all")), {
      timeout: 15000,
      timeoutMsg: "update-all should leave once only the incompatible update remains",
    });
    const final = await getPluginOverview();
    expect(findInstalled(final, INSTALLED)).toMatchObject({
      version: "1.0.0",
      enabled: true,
      updateStatus: "update-available",
    });
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    screenshots.push(await capturePluginManualReview(CASE_ID, "after-update-all-en-US-zai-dark"));
  });
});
