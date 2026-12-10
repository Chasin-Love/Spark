import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_LOGIN_API_KEY_SKIP_BUTTON,
  TID_LOGIN_USE_API_KEY_BUTTON,
  TID_TASK_SETTINGS_BUTTON,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { sel } from "#e2e/helpers/selectors";
import {
  CN_UNLINKED_E2E_USER_ID,
  CN_UNLINKED_E2E_SPARK_JWT,
  buildCnUnlinkedSessionCredentials,
} from "#e2e/helpers/start-plan-cn-unlinked-fixture";
import {
  addMarketplaceSourceThroughAgent,
  capturePluginManualReview,
  clickPluginControl,
  getPluginOverview,
  hasPluginControl,
  installMarketplacePluginThroughAgent,
  openPluginSettings,
  requirePluginManualReview,
  setPluginPresentation,
  waitForPluginCard,
  waitForPluginControl,
  waitUntilPluginOverview,
} from "#e2e/helpers/plugin-management-lifecycle";

// PLM-REGION-001 (the "region-targeted display by login" section of docs/plugin-marketplace-ui-ux.md):
// The local directory market has three plugins - domestic only (regions: ["cn"]), overseas only (regions: ["global", unknown value]), and unlabeled.
// The store derives the region from the current login channel: zai → global, zai_cn / bigmodel → cn, no filtering while logged out.
// Installed plugins are unaffected by region. Every channel switch rewrites the isolated credentials after Electron quits, then reads them on a cold start.
// While login info is being read or fails to read, the region is unknown: only entries with regions are hidden, unlabeled ones show as usual.
const CASE_ID = "PLM-REGION-001";
const MARKET = "e2e-region-market";
const CN_ONLY_NAME = "e2e-region-cn-only";
const CN_ONLY = `${CN_ONLY_NAME}@${MARKET}`;
const GLOBAL_ONLY_NAME = "e2e-region-global-only";
const GLOBAL_ONLY = `${GLOBAL_ONLY_NAME}@${MARKET}`;
const ALL_REGIONS = `e2e-region-all-regions@${MARKET}`;
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-store-login-region/store-market",
);
const SCREENSHOT_WIDTH = 1440;
const SCREENSHOT_HEIGHT = 900;

type LoginProvider = "zai" | "zai_cn" | null;

/**
 * A synthetic login session for the target channel. Startup recovery requires a Spark JWT (without it, zai is sent back to the login page);
 * here the JWT and user from the domestic new-account fixture are reused: the local account control plane only accepts this JWT's profile requests,
 * and the other account interfaces also stay on the local mock, so no live 401 is triggered. zai_cn uses the fixture directly; zai only swaps the channel key.
 */
function buildLoginCredentials(provider: Exclude<LoginProvider, null>): Record<string, string> {
  if (provider === "zai_cn") return buildCnUnlinkedSessionCredentials();
  return {
    "oauth:active_provider": provider,
    "oauth:session_revision": `e2e-region-${provider}-revision`,
    [`oauth:${provider}:access_token`]: `e2e-region-${provider}-token`,
    [`oauth:${provider}:user_info`]: JSON.stringify({
      user_id: CN_UNLINKED_E2E_USER_ID,
      name: "Region User",
    }),
    forgejwttoken: CN_UNLINKED_E2E_SPARK_JWT,
  };
}

/** Rewrite the credentials after Electron quits and cold-start, avoiding a race with the old Host's account refresh. */
async function relaunchWithLogin(provider: LoginProvider): Promise<void> {
  await reloadElectronSessionPreservingBrowserProfile(browser, {
    afterElectronProcessExit: async () => {
      const { credentialsFile, appDataDir } = getE2EAppDataPaths();
      const credentials = JSON.parse(await readFile(credentialsFile, "utf8")) as Record<
        string,
        string
      >;
      for (const key of Object.keys(credentials)) {
        if (key.startsWith("oauth:") || key === "forgejwttoken" || key === "auth_token") {
          delete credentials[key];
        }
      }
      if (provider) Object.assign(credentials, buildLoginCredentials(provider));
      await writeFile(credentialsFile, JSON.stringify(credentials), "utf8");
      // After switching entries, do not let the old plan-family selection send startup back to the login gate; this case only verifies store display.
      const settingsFile = join(appDataDir, "setting.json");
      const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<string, unknown>;
      delete settings.providerFamilyDomain;
      delete settings.providerFamilyConnectionSelections;
      settings.providerFamilyDomainMigrated = true;
      await writeFile(settingsFile, JSON.stringify(settings), "utf8");
    },
  });
  if (!provider) {
    // A logged-out cold start shows WelcomeScreen first; take the public 「暂不设置」 ("Skip for now") path into the anonymous workspace.
    await browser.waitUntil(
      async () =>
        (await $(sel(TID_TASK_SETTINGS_BUTTON)).isExisting()) ||
        (await $('[data-testid="onboarding-page"]').isExisting()) ||
        (await $(sel(TID_LOGIN_USE_API_KEY_BUTTON)).isExisting()),
      { timeout: 60_000, timeoutMsg: "未登录冷启动后既没有工作区也没有欢迎页" },
    );
    if (await $(sel(TID_LOGIN_USE_API_KEY_BUTTON)).isExisting()) {
      await $(sel(TID_LOGIN_USE_API_KEY_BUTTON)).click();
      await $(sel(TID_LOGIN_API_KEY_SKIP_BUTTON)).click();
    }
  }
  await skipOccupationOnboardingIfPresent();
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60_000);
}

/**
 * Open the store's personal section, wait for the unlabeled plugin to appear (proving the catalog rendered), then read whether the three cards exist.
 * `sidebar`: with the store already open, clicking the sidebar's 「插件」 ("Plugins") entry remounts the store page (entering settings from the store and clicking "Browse" never leaves the settings page).
 */
async function readVisibleRegionCards(
  entry: "settings" | "sidebar" = "settings",
): Promise<Record<string, boolean>> {
  await setPluginPresentation({
    locale: "zh-CN",
    theme: "zai-light",
    width: SCREENSHOT_WIDTH,
    height: SCREENSHOT_HEIGHT,
  });
  if (entry === "settings") {
    await openPluginSettings();
  } else {
    await clickPluginControl("plugin-store-sidebar-open");
    await waitForPluginControl("plugin-store-list", {}, 30_000);
  }
  await clickPluginControl("plugin-store-segment-personal");
  await waitForPluginCard(ALL_REGIONS, 60_000);
  return {
    [CN_ONLY]: await hasPluginControl("plugin-store-card", { pluginId: CN_ONLY }),
    [GLOBAL_ONLY]: await hasPluginControl("plugin-store-card", { pluginId: GLOBAL_ONLY }),
    [ALL_REGIONS]: await hasPluginControl("plugin-store-card", { pluginId: ALL_REGIONS }),
  };
}

type ActiveProviderGateMode = "hold" | "fail";

/**
 * Sub-items g, h: make the store's read of activeProvider hang or throw, without changing product code.
 *
 * Walk up the React fiber from the mounted store root to the ServiceProvider's service object, and temporarily swap its oauthService
 * for a proxy: only getActiveProvider is intercepted, all other methods forward to the original RPC proxy. Reopen the store afterwards,
 * and the newly mounted useOAuth reads this proxy. Returns the number of replaced service objects.
 */
async function gateActiveProviderRead(mode: ActiveProviderGateMode): Promise<number> {
  return browser.execute((gateMode: ActiveProviderGateMode) => {
    const state = window as any;
    if (state.__e2eRegionGate) throw new Error("activeProvider 读取闸门已安装");
    const element = document.querySelector('[data-testid="plugin-store-root"]');
    if (!element) throw new Error("商店未挂载，找不到服务对象");
    let fiber = (element as any)[
      Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
    ];
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gate = {
      mode: gateMode as ActiveProviderGateMode | null,
      calls: 0,
      release,
      patched: [] as Array<{ services: any; original: any }>,
    };
    while (fiber) {
      const value = fiber.memoizedProps?.value;
      if (
        value &&
        typeof value === "object" &&
        value.oauthService &&
        !gate.patched.some((entry) => entry.services === value)
      ) {
        const original = value.oauthService;
        const wrapper = new Proxy(original, {
          get(_target, key) {
            if (key !== "getActiveProvider") return original[key];
            return async () => {
              if (gate.mode === "fail") {
                gate.calls += 1;
                throw new Error("E2E: activeProvider read failed");
              }
              if (gate.mode === "hold") {
                gate.calls += 1;
                await released;
              }
              return original.getActiveProvider();
            };
          },
        });
        value.oauthService = wrapper;
        if (value.oauthService !== wrapper) throw new Error("服务对象的 oauthService 不可替换");
        gate.patched.push({ services: value, original });
      }
      fiber = fiber.return;
    }
    if (gate.patched.length === 0) throw new Error("没有找到带 oauthService 的服务对象");
    state.__e2eRegionGate = gate;
    return gate.patched.length;
  }, mode);
}

/** Read the count of getActiveProvider calls the gate intercepted, proving the store truly sat in reading or failed state. */
async function readGatedActiveProviderCalls(): Promise<number> {
  return browser.execute(() => (window as any).__e2eRegionGate?.calls ?? 0);
}

/** Release the hung reads and restore the service object to the original oauthService. */
async function releaseActiveProviderGate(): Promise<void> {
  await browser.execute(() => {
    const state = window as any;
    const gate = state.__e2eRegionGate;
    if (!gate) return;
    gate.mode = null;
    gate.release();
    for (const entry of gate.patched) entry.services.oauthService = entry.original;
    delete state.__e2eRegionGate;
  });
}

/**
 * A 2x-clarity screenshot for the comparison images: temporarily set the viewport to 1440x900@2x via the main process CDP, restoring it after the shot.
 * The screenshot is only review evidence; on failure, fall back to a plain screenshot without affecting the behavior assertions.
 */
async function captureHiDpi(label: string): Promise<string> {
  const fallback = await capturePluginManualReview(CASE_ID, label);
  const base64 = await browser.electron
    .execute(
      async (electron, size) => {
        const window = electron.BrowserWindow.getAllWindows().find(
          (candidate) =>
            candidate.isVisible() && candidate.webContents.getURL().startsWith("file://"),
        );
        if (!window) return null;
        const debuggerApi = window.webContents.debugger;
        const attachedBefore = debuggerApi.isAttached();
        if (!attachedBefore) debuggerApi.attach("1.3");
        try {
          await debuggerApi.sendCommand("Emulation.setDeviceMetricsOverride", {
            width: size.width,
            height: size.height,
            deviceScaleFactor: 2,
            mobile: false,
          });
          await new Promise((done) => setTimeout(done, 800));
          const result = (await debuggerApi.sendCommand("Page.captureScreenshot", {
            format: "png",
          })) as { data: string };
          return result.data;
        } finally {
          await debuggerApi.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => {});
          if (!attachedBefore) debuggerApi.detach();
        }
      },
      { width: SCREENSHOT_WIDTH, height: SCREENSHOT_HEIGHT },
    )
    .catch(() => null);
  if (!base64) return fallback;
  const path = fallback.replace(/\.png$/u, "@2x.png");
  await writeFile(path, Buffer.from(base64, "base64"));
  return path;
}

describe("PLM-REGION-001 插件商店按登录区域定向展示", () => {
  after(async () => {
    await releaseActiveProviderGate().catch(() => {});
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("zai 隐藏仅国内、zai_cn/bigmodel 隐藏仅海外、读取中或失败隐藏定向、未登录全显示、已安装不受影响", async function () {
    this.timeout(600_000);
    requirePluginManualReview();
    const { homeDir } = getE2EAppDataPaths();
    const market = join(homeDir, "fixtures", "plugin-store-login-region", "store-market");
    await mkdir(market, { recursive: true });
    await cp(FIXTURE_ROOT, market, { recursive: true, force: true });
    await addMarketplaceSourceThroughAgent(market);
    await waitUntilPluginOverview(
      (overview) =>
        [CN_ONLY, GLOBAL_ONLY, ALL_REGIONS].every((id) =>
          overview.availablePlugins.some((plugin) => plugin.id === id),
        ),
      "the local market should list all three region plugins",
      60_000,
    );
    // The CLI only passes through region values it recognizes, dropping unknown ones; unlabeled entries have no regions.
    const overview = await getPluginOverview();
    const listingOf = (id: string) =>
      overview.availablePlugins.find((plugin) => plugin.id === id)?.listing;
    expect(listingOf(CN_ONLY)?.regions).toEqual(["cn"]);
    expect(listingOf(GLOBAL_ONLY)?.regions).toEqual(["global"]);
    expect(listingOf(ALL_REGIONS)?.regions).toBeUndefined();

    // (a) The startup fixture is a bigmodel login (an old channel, counts as domestic): the overseas-only plugin is not visible.
    expect(await readVisibleRegionCards()).toEqual({
      [CN_ONLY]: true,
      [GLOBAL_ONLY]: false,
      [ALL_REGIONS]: true,
    });

    // (g) Login info still being read: region unknown, neither domestic-only nor overseas-only shows, unlabeled shows as usual;
    // after release, the domestic-only plugin shows per bigmodel (domestic).
    expect(await gateActiveProviderRead("hold")).toBeGreaterThan(0);
    expect(await readVisibleRegionCards("sidebar")).toEqual({
      [CN_ONLY]: false,
      [GLOBAL_ONLY]: false,
      [ALL_REGIONS]: true,
    });
    expect(await readGatedActiveProviderCalls()).toBeGreaterThan(0);
    await capturePluginManualReview(CASE_ID, "region-loading");
    await releaseActiveProviderGate();
    await waitForPluginCard(CN_ONLY, 30_000);
    expect(await hasPluginControl("plugin-store-card", { pluginId: GLOBAL_ONLY })).toBe(false);

    // (h) Login info read failed: treated as unknown the same way, never released as if logged out.
    expect(await gateActiveProviderRead("fail")).toBeGreaterThan(0);
    try {
      expect(await readVisibleRegionCards("sidebar")).toEqual({
        [CN_ONLY]: false,
        [GLOBAL_ONLY]: false,
        [ALL_REGIONS]: true,
      });
      expect(await readGatedActiveProviderCalls()).toBeGreaterThan(0);
      await capturePluginManualReview(CASE_ID, "region-read-failed");
    } finally {
      await releaseActiveProviderGate();
    }

    // (b) zai (overseas) login: the domestic-only plugin is not visible.
    await relaunchWithLogin("zai");
    expect(await readVisibleRegionCards()).toEqual({
      [CN_ONLY]: false,
      [GLOBAL_ONLY]: true,
      [ALL_REGIONS]: true,
    });
    await captureHiDpi("after-global");

    // (c) zai_cn (domestic) login: the overseas-only plugin is not visible.
    await relaunchWithLogin("zai_cn");
    expect(await readVisibleRegionCards()).toEqual({
      [CN_ONLY]: true,
      [GLOBAL_ONLY]: false,
      [ALL_REGIONS]: true,
    });
    await captureHiDpi("after-cn");

    // (d) Logged out: no filtering, all three are there.
    await relaunchWithLogin(null);
    expect(await readVisibleRegionCards()).toEqual({
      [CN_ONLY]: true,
      [GLOBAL_ONLY]: true,
      [ALL_REGIONS]: true,
    });
    await capturePluginManualReview(CASE_ID, "signed-out");

    // (e) An installed overseas-only plugin stays in the store after switching to a domestic login.
    await installMarketplacePluginThroughAgent(GLOBAL_ONLY_NAME, MARKET);
    await relaunchWithLogin("zai_cn");
    expect(await readVisibleRegionCards()).toEqual({
      [CN_ONLY]: true,
      [GLOBAL_ONLY]: true,
      [ALL_REGIONS]: true,
    });
    await capturePluginManualReview(CASE_ID, "cn-installed-global-only");
  });
});
