import { fileURLToPath } from "node:url";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_LOCALE_SELECT_ITEM,
  TID_SETTINGS_LOCALE_SELECT_TRIGGER,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  quitElectronAppGracefully,
  readSettings,
  seedSettings,
  waitForDefaultWorkspaceReady,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { startHelpConfigFixture } from "#e2e/helpers/help-client-config-fixture";
import { openFaultInjectedHostWindow } from "#e2e/helpers/subagent-host-window";

type Locale = "zh-CN" | "en-US" | "ja-JP" | "ru-RU" | "ko-KR";
type HelpServer = Awaited<ReturnType<typeof startHelpConfigFixture>>;
type Request = HelpServer["requests"][number];

const HELP_MENU_TRIGGER = 'button[data-testid="workspace-help-menu-trigger"]';
// Unlike Main's startup default language (DEFAULT_LOCALE = zh-CN), a warmup request carrying it proves the persisted language was read.
const PERSISTED: Locale = "en-US";
const SWITCHED: Locale = "zh-CN";
const HOST_PRELOAD = fileURLToPath(
  new URL("../../helpers/subagent-host-faults.cjs", import.meta.url),
);

// spec：docs/forge-endpoint-client-language-header.md。
// Host requests go through NodeApiClient and carry x-request-id; Main requests go through Electron net and do not. This tells the two chains apart.
const isHost = (request: Request) => Boolean(request.headers["x-request-id"]);
function expectLanguage(requests: Request[], locale: Locale) {
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.map((request) => request.headers["x-client-language"])).toEqual(
    requests.map(() => locale),
  );
}

/**
 * setting.json persistence format: the old fields locale/localePreference only get the Chinese/English values that old versions like v3.17.x recognize
 * (otherwise after a downgrade the old version's schema validation fails and resets all settings); the real language goes into uiLocale/uiLocalePreference.
 */
async function expectPersistedLocale(locale: Locale) {
  const legacy = locale === "zh-CN" ? "zh-CN" : "en-US";
  const expected = {
    locale: legacy,
    localePreference: legacy,
    uiLocale: locale,
    uiLocalePreference: locale,
  };
  let last: Record<string, unknown> = {};
  await browser
    .waitUntil(
      async () => {
        const raw: Record<string, unknown> = await readSettings();
        last = {
          locale: raw.locale,
          localePreference: raw.localePreference,
          uiLocale: raw.uiLocale,
          uiLocalePreference: raw.uiLocalePreference,
        };
        return JSON.stringify(last) === JSON.stringify(expected);
      },
      { timeout: 15000, interval: 300 },
    )
    .catch(() => undefined);
  expect(last).toEqual(expected);
}

describe("Forge endpoint X-Client-Language 跟随界面语言", () => {
  let external: Awaited<ReturnType<typeof browser.electron.mock>>;
  const servers: HelpServer[] = [];

  async function mockExternal() {
    external = await browser.electron.mock("shell", "openExternal");
    await external.mockResolvedValue(undefined);
  }
  afterEach(async () => {
    await browser.keys("Escape");
    await browser.electron.restoreAllMocks();
  });
  after(async () => {
    for (const server of servers) await server.close();
    await clearAppData();
  });

  async function startServer() {
    const server = await startHelpConfigFixture({
      community_urls: {
        "zh-CN": "https://example.com/E2E_CLIENT_LANGUAGE_ZH",
        "en-US": "https://example.com/E2E_CLIENT_LANGUAGE_EN",
      },
    });
    servers.push(server);
    return server;
  }

  /** Open the help menu in the current window, returning the client/configs requests newly issued by that window's Host. */
  async function openHelpMenuForHostRequests(server: HelpServer) {
    const before = server.requests.filter(isHost).length;
    await $(HELP_MENU_TRIGGER).click();
    await browser.waitUntil(async () => server.requests.filter(isHost).length > before, {
      timeout: 15000,
      timeoutMsg: "打开帮助菜单后 Host 没有请求 client/configs",
    });
    await browser.keys("Escape");
    return server.requests.filter(isHost).slice(before);
  }

  async function openCommunityForMainRequests(server: HelpServer) {
    const before = server.requests.filter((request) => !isHost(request)).length;
    await browser.execute(async () => {
      await (
        window as unknown as { forge: { executeDesktopCommand(command: string): Promise<void> } }
      ).forge.executeDesktopCommand("openCommunity");
    });
    await browser.waitUntil(
      async () => server.requests.filter((request) => !isHost(request)).length > before,
      { timeout: 15000, timeoutMsg: "openCommunity 后 Main 没有请求帮助配置" },
    );
    return server.requests.filter((request) => !isHost(request)).slice(before);
  }

  async function selectLocaleInSettings(locale: Locale) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
      timeout: 15000,
      timeoutMsg: "没有找到设置入口按钮",
    });
    await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).waitForDisplayed({ timeout: 15000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"), {
      timeout: 15000,
      timeoutMsg: "设置页没有出现通用分区入口",
    });
    await clickTestIdByWebDriver(TID_SETTINGS_LOCALE_SELECT_TRIGGER, {
      timeout: 15000,
      timeoutMsg: "界面语言下拉触发器没有出现",
    });
    await clickTestIdByDom(testId(TID_SETTINGS_LOCALE_SELECT_ITEM, locale), {
      timeout: 15000,
      timeoutMsg: `界面语言下拉项没有出现: ${locale}`,
    });
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15000,
      timeoutMsg: "设置页没有返回按钮",
    });
  }

  it("CLH-01: 重启后启动预热、Host 与 Main 的请求都使用持久化界面语言", async function () {
    this.timeout(120000);
    await waitForDefaultWorkspaceReady(30000);
    const server = await startServer();
    await quitElectronAppGracefully();
    await seedSettings({
      locale: PERSISTED,
      localePreference: PERSISTED,
      sparkEndpointOrigin: server.origin,
      lastWorkspaceSession: [
        { kind: "local", workspacePath: DEFAULT_WORKSPACE, workspacePurpose: "project" },
      ],
      lastActiveTabIndex: 0,
    });
    await browser.reloadSession();
    await waitForDefaultWorkspaceReady(30000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    await mockExternal();

    // The Main requests arriving before the user action are only the client/configs gray-release warmup (possibly several gray items);
    // results enter a 1-hour cache that Main's help config reuses later, so this case's Main chain only looks at the warmup.
    // Note: moving the warmup back before the persisted-language read still passes this case (verified) - the warmup has two more awaits before reading the language,
    // and the startup read finishes first under normal timing. That order can only be guaranteed by code; E2E cannot stably reproduce the race.
    await browser.waitUntil(async () => server.requests.some((request) => !isHost(request)), {
      timeout: 15000,
      timeoutMsg: "启动后 Main 没有发出 client/configs 灰度预热",
    });
    expectLanguage(
      server.requests.filter((request) => !isHost(request)),
      PERSISTED,
    );

    // The renderer syncs the language to Main when it mounts, and Main pushes it to Host, so InitLocal cannot be proven alone here;
    // the InitLocal dispatch is covered by the desktopWindowLifecycle unit test (removing InitLocal still passes this case, verified).
    expectLanguage(await openHelpMenuForHostRequests(server), PERSISTED);
  });

  it("CLH-02: 语言写入失败时，切换仍实时到达 Main 与每个窗口的 Host", async function () {
    this.timeout(150000);
    await mockExternal();
    const firstHandle = await browser.getWindowHandle();
    // Only the second window's Host fails to write setting.json; the language is switched on that window's settings page, so persistence must fail.
    const second = await openFaultInjectedHostWindow(HOST_PRELOAD, {
      SPARK_E2E_FS_FAULTS: JSON.stringify([
        {
          id: "client-language-settings-write",
          code: "EACCES",
          operations: ["writeFile"],
          pathEndsWith: "setting.json",
          // By default the fault fires once and is consumed by the startup write; this case requires that Host to be unable to persist the whole time.
          maxMatches: 0,
        },
      ]),
    });
    try {
      await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
      await selectLocaleInSettings(SWITCHED);
      // A failed write does not roll back the UI language; the help button copy confirms the UI has switched to Chinese.
      await expect($(HELP_MENU_TRIGGER)).toHaveAttribute("aria-label", "帮助");

      // Public config is cached per endpoint for 1 hour; only a fresh endpoint issues a new request.
      const server = await startServer();
      await seedSettings({ sparkEndpointOrigin: server.origin });

      expectLanguage(await openHelpMenuForHostRequests(server), SWITCHED);
      await browser.switchToWindow(firstHandle);
      expectLanguage(await openHelpMenuForHostRequests(server), SWITCHED);
      expectLanguage(await openCommunityForMainRequests(server), SWITCHED);
      // The disk still holds the old language: the request above can only come from the live language in memory.
      expect((await readSettings()).locale).toBe(PERSISTED);
    } finally {
      await browser.electron.execute(
        (electron, id) => electron.BrowserWindow.fromId(id)?.destroy(),
        second.windowId,
      );
      await browser.switchToWindow(firstHandle);
    }
  });

  it("CLH-03: 切到日/俄/韩语后，Host 与 Main 的新请求立即带对应 BCP-47 语言", async function () {
    this.timeout(180000);
    await mockExternal();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    for (const locale of ["ja-JP", "ru-RU", "ko-KR"] as const) {
      await selectLocaleInSettings(locale);
      // Downgrade compatibility (docs/i18n/ui-locales.md): the old fields only store Chinese/English; the real choice lives in the new uiLocale field.
      await expectPersistedLocale(locale);
      // Public config is cached per endpoint for 1 hour; use a fresh endpoint per language, ensuring each request really goes out.
      const server = await startServer();
      await seedSettings({ sparkEndpointOrigin: server.origin });
      expectLanguage(await openHelpMenuForHostRequests(server), locale);
      expectLanguage(await openCommunityForMainRequests(server), locale);
      // The community channel only ships Chinese and English; a non-Chinese UI language opens the English channel.
      await browser.waitUntil(
        async () => {
          await external.update();
          return external.mock.calls.length > 0;
        },
        { timeout: 15000, timeoutMsg: `${locale} 下 openCommunity 没有打开外部链接` },
      );
      expect(external.mock.calls.at(-1)?.[0]).toBe("https://example.com/E2E_CLIENT_LANGUAGE_EN");
    }
  });
  async function restartWithSeed(seed: Record<string, unknown>) {
    await waitForDefaultWorkspaceReady(30000);
    const server = await startServer();
    // The renderer's localStorage preference beats setting.json and survives restarts; clear the leftover from the previous case (CLH-03 switched to
    // ko-KR at the end); this case only verifies the setting.json read.
    await browser.execute(() => localStorage.removeItem("spark-locale-preference"));
    await quitElectronAppGracefully();
    await seedSettings({
      ...seed,
      sparkEndpointOrigin: server.origin,
      lastWorkspaceSession: [
        { kind: "local", workspacePath: DEFAULT_WORKSPACE, workspacePurpose: "project" },
      ],
      lastActiveTabIndex: 0,
    } as Parameters<typeof seedSettings>[0]);
    await browser.reloadSession();
    await waitForDefaultWorkspaceReady(30000);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    await mockExternal();
    await browser.waitUntil(async () => server.requests.some((request) => !isHost(request)), {
      timeout: 15000,
      timeoutMsg: "启动后 Main 没有发出 client/configs 灰度预热",
    });
    return server;
  }

  it("CLH-04: 新格式（旧字段降级为 en-US、uiLocale=ja-JP）冷启动后请求仍带 ja-JP", async function () {
    this.timeout(120000);
    // Main's cold-start synchronous read of setting.json must prefer the new field; reading the old field would degrade the first request to en-US.
    const server = await restartWithSeed({
      locale: "en-US",
      localePreference: "en-US",
      uiLocale: "ja-JP",
      uiLocalePreference: "ja-JP",
    });
    expectLanguage(
      server.requests.filter((request) => !isHost(request)),
      "ja-JP",
    );
    expectLanguage(await openHelpMenuForHostRequests(server), "ja-JP");
    await expectPersistedLocale("ja-JP");
  });

  it("CLH-05: 旧字段直接存 ja-JP（开发期内部版本写入）仍识别，并迁移成降级格式", async function () {
    this.timeout(120000);
    const server = await restartWithSeed({ locale: "ja-JP", localePreference: "ja-JP" });
    expectLanguage(
      server.requests.filter((request) => !isHost(request)),
      "ja-JP",
    );
    expectLanguage(await openHelpMenuForHostRequests(server), "ja-JP");
    // Reading an old-field value the old version does not recognize migrates and persists immediately, avoiding the old version resetting the whole settings after a downgrade.
    await expectPersistedLocale("ja-JP");
  });
});
