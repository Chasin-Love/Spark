import { readFile, writeFile } from "node:fs/promises";
import { BUILTIN_MODEL_PROVIDER_IDS as ids } from "@spark/shared";
import { TID_LOGIN_TRIGGER } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  readSettings,
  seedCredentials,
  seedSettings,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { resetCodingPlanUpgradeMockServer } from "#e2e/helpers/coding-plan-upgrade-mock-server";
import {
  readCodingPlanUpgradeMockRequests,
  waitForCodingPlanUpgradeMockRequest,
  waitForCodingPlanWebviewDisplayed,
} from "#e2e/helpers/coding-plan-upgrade-webview";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { sel } from "#e2e/helpers/selectors";

const TID_SIDEBAR_CODING_PLAN_UPGRADE_BUTTON = "sidebar-coding-plan-upgrade-button";

/**
 * AUTH-CN-STALE-DOMAIN: when not logged in, on the API Key page "Skip" chose Z.ai, then logged in through the domestic entry (zai_cn).
 * User feedback (Windows 3.18.2): the upgrade plan page keeps showing "Waiting for the App's login information".
 * Root cause: login/startup recovery kept using providerFamilyDomain=zai which the account cannot use, neither account plan is the current connection,
 * and the upgrade entry falls back by zai to open the Z.ai purchase page; the official site always judges the zai page + active_provider=zai_cn as missing login information.
 */
describe("AUTH-CN-STALE-DOMAIN: 国内关联账号纠正登录前跳过写入的 Z.ai 运行域", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CSD-01: 启动恢复把 domain 纠正为 bigmodel，套餐成为当前连接，升级打开 BigModel 购买页", async function () {
    this.timeout(180_000);
    const { baseUrls } = await readCodingPlanUpgradeMockRequests();
    // No-subscription scenario: the avatar menu has no usable plan, so it can only fall back by family, consistent with the user's actual situation.
    await Promise.all(
      baseUrls.map((url) => resetCodingPlanUpgradeMockServer(url, "personal-sold-out")),
    );

    // Writing the seed while the old Host is alive races with async migration/account refresh; write this case's data after the exit barrier.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        await seedCredentials("zai-webview-oauth-token");
        const { credentialsFile } = getE2EAppDataPaths();
        const credentials = JSON.parse(await readFile(credentialsFile, "utf8")) as Record<
          string,
          string
        >;
        for (const key of Object.keys(credentials)) {
          if (key.startsWith("oauth:") || key === "zcodejwttoken") delete credentials[key];
        }
        Object.assign(credentials, {
          "oauth:active_provider": "zai_cn",
          "oauth:session_revision": "e2e-stale-domain-revision",
          "oauth:zai_cn:access_token": "e2e-cn-upstream-oauth",
          "oauth:zai_cn:user_info": JSON.stringify({
            user_id: "zcode-primary-user",
            name: "CN User",
          }),
          "oauth:linked_bigmodel": JSON.stringify({
            userId: "zcode-primary-user",
            customerId: "e2e-user",
            accessToken: "e2e-linked-bigmodel-jwt",
          }),
          zcodejwttoken: "e2e-cn-zcode-jwt",
        });
        await writeFile(credentialsFile, JSON.stringify(credentials), "utf8");
        await seedSettings({
          // The runtime domain written by "Skip" before login; the current account has only BigModel material.
          providerFamilyDomain: "zai",
          providerFamilyDomainMigrated: true,
          providerFamilyConnectionSelections: { bigmodel: { kind: "individual-coding-plan" } },
          lastWorkspaceSession: [
            { kind: "local", workspacePath: DEFAULT_WORKSPACE, workspacePurpose: "project" },
          ],
          lastActiveTabIndex: 0,
        });
      },
    });
    await skipOccupationOnboardingIfPresent();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60_000);

    // 1. The runtime domain is corrected by the family the account can use, and the saved BigModel choice is kept.
    await browser.waitUntil(
      async () => (await readSettings()).providerFamilyDomain === "bigmodel",
      {
        timeout: 30_000,
        timeoutMsg: `providerFamilyDomain 没有纠正为 bigmodel: ${JSON.stringify(
          (await readSettings()).providerFamilyDomain ?? null,
        )}`,
      },
    );
    expect((await readSettings()).providerFamilyConnectionSelections).toMatchObject({
      bigmodel: { kind: "individual-coding-plan" },
    });

    // 2. The account plan becomes the current execution connection again (before the fix, with domain=zai both were current=false).
    for (const providerId of [ids.bigmodelIndividualCodingPlan, ids.bigmodelStartPlan]) {
      await browser.waitUntil(async () => (await readAccountState(providerId))?.current === true, {
        timeout: 30_000,
        timeoutMsg: `${providerId} 没有成为当前连接: ${JSON.stringify(
          await readAccountState(providerId),
        )}`,
      });
    }

    // 3. Upgrading from the avatar menu opens the BigModel purchase page, not Z.ai.
    // Precondition: when the upgrade entry gate is not ready, a click only retries and does not open the purchase page; first wait for it to be ready and keep the scene.
    await browser.waitUntil(async () => (await readUpgradeEntryGateStatus()) === "ready", {
      timeout: 30_000,
      timeoutMsg: `升级入口门禁未就绪: ${await readUpgradeEntryGateStatus()}；mock 请求: ${(
        await readCodingPlanUpgradeMockRequests()
      ).requests
        .map((request) => `${request.method} ${request.path}`)
        .join(" / ")}`,
    });
    const profileTrigger = await $(sel(TID_LOGIN_TRIGGER));
    await profileTrigger.waitForDisplayed({ timeout: 15_000, timeoutMsg: "没有找到头像菜单入口" });
    await profileTrigger.click();
    const upgrade = await $(sel(TID_SIDEBAR_CODING_PLAN_UPGRADE_BUTTON));
    await upgrade.waitForClickable({ timeout: 30_000, timeoutMsg: "头像菜单没有可点击的升级入口" });
    await upgrade.click();
    await waitForCodingPlanWebviewDisplayed();
    await waitForCodingPlanUpgradeMockRequest(
      (request) => request.path === "/coding-plan" && request.query.embedded === "app",
      "升级入口没有请求购买页",
    );
    const pageRequests = (await readCodingPlanUpgradeMockRequests()).requests.filter(
      (request) => request.path === "/coding-plan",
    );
    expect(pageRequests.map((request) => request.query.provider)).toEqual(
      pageRequests.map(() => "bigmodel"),
    );
  });

  it("CSD-02: 已保存选择的 domain 在关联失效后重启保持不变，不自动切到登录家族", async function () {
    this.timeout(120_000);
    const { baseUrls } = await readCodingPlanUpgradeMockRequests();
    await Promise.all(
      baseUrls.map((url) => resetCodingPlanUpgradeMockServer(url, "personal-sold-out")),
    );
    const selections = { bigmodel: { kind: "individual-coding-plan" as const } };
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        // Z.ai is the main login, and the user once explicitly chose the BigModel personal plan; the associated material has expired and been cleared, leaving the account with only zai.
        await seedCredentials("zai-webview-oauth-token");
        await seedSettings({
          providerFamilyDomain: "bigmodel",
          providerFamilyDomainMigrated: true,
          providerFamilyConnectionSelections: selections,
          lastWorkspaceSession: [
            { kind: "local", workspacePath: DEFAULT_WORKSPACE, workspacePurpose: "project" },
          ],
          lastActiveTabIndex: 0,
        });
      },
    });
    await skipOccupationOnboardingIfPresent();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60_000);
    // Startup alignment runs right after the background association backfill (profile query); use it as the anchor and then observe the full window.
    await waitForCodingPlanUpgradeMockRequest(
      (request) => request.path === "/api/v1/oauth/profile",
      "启动后台补关联没有查询 profile",
    );
    // Negative assertion: fail as soon as the domain changes within the window (the pre-fix implementation would switch to zai here).
    const changed = await browser
      .waitUntil(async () => (await readSettings()).providerFamilyDomain !== "bigmodel", {
        timeout: 15_000,
      })
      .then(() => true)
      .catch(() => false);
    const settings = await readSettings();
    expect({ changed, domain: settings.providerFamilyDomain ?? null }).toEqual({
      changed: false,
      domain: "bigmodel",
    });
    // The original choice intent is kept, and a connection of another family is not initialized for the user.
    expect(settings.providerFamilyConnectionSelections).toEqual(selections);
  });
});

async function readUpgradeEntryGateStatus(): Promise<string | null> {
  return browser.execute((id) => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    if (!element) return null;
    let fiber = (element as any)[
      Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
    ];
    while (fiber) {
      // The context value of CodingPlanUpgradeDialogProvider carries both inventory and openCodingPlanUpgrade.
      const value = fiber.memoizedProps?.value;
      if (value?.inventory && value?.openCodingPlanUpgrade) return value.inventory.status;
      fiber = fiber.return;
    }
    return null;
  }, TID_LOGIN_TRIGGER);
}

async function readAccountState(providerId: string): Promise<{
  availability?: string;
  current?: boolean;
  unavailableReason?: string;
} | null> {
  return browser.execute(
    async (id, targetProviderId) => {
      const element = document.querySelector(`[data-testid="${id}"]`);
      if (!element) return null;
      let fiber = (element as any)[
        Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
      ];
      while (fiber) {
        const value = fiber.memoizedProps?.value;
        const services = value?.providerSettingsService ? value : fiber.memoizedProps?.services;
        if (services?.providerSettingsService) {
          // Read only the Host's current account projection, and do not let the test issue a refresh that masks the state.
          const view = await services.providerSettingsService.getView();
          return (
            view.providers.find((provider: any) => provider.providerId === targetProviderId)
              ?.accountState ?? null
          );
        }
        fiber = fiber.return;
      }
      return null;
    },
    TID_LOGIN_TRIGGER,
    providerId,
  );
}
