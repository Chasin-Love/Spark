import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILTIN_MODEL_PROVIDER_IDS as ids } from "@spark/shared";
import {
  TID_LOGIN_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_OAUTH_LOGIN_BUTTON,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  readSettings,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import {
  CN_UNLINKED_E2E_UPSTREAM_TOKEN,
  CN_UNLINKED_E2E_SPARK_JWT,
  buildCnUnlinkedSessionCredentials,
} from "#e2e/helpers/start-plan-cn-unlinked-fixture";
import { selectRegistryProviderModelById } from "#e2e/helpers/upstream-provider";
import { getV4ModelConfig, prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

interface MockRequest {
  method: string;
  path: string;
  headers: { authorization?: string };
}

/**
 * AUTH-CN-START: login through the domestic entry (zai_cn), for a new account that has never registered with BigModel.
 * Before the fix the Start Plan identity had to come from plan-family material: both Starts were judged not connected, showing "Login required",
 * and the settings page showed two Start entries at once. Start is a Spark user-level entitlement and needs only the Spark JWT.
 */
describe("AUTH-CN-START: 国内登录未关联 BigModel 时使用 Start Plan", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CNS-01: 只显示 BigModel 的 Start，用 ZCode JWT 查询并可选择 Start 模型", async function () {
    this.timeout(240_000);
    const upstream = process.env.SPARK_E2E_CODING_PLAN_MOCK_URL;
    if (!upstream) throw new Error("Missing isolated account control plane");
    await prepareV4ConversationE2E({ skipProvider: true });
    // Start balance returns a valid trial plan and the GLM-5.3 quota; the control plane request records are cleared at the same time.
    const scenario = await fetch(`${upstream}/__e2e/coding-plan/scenario`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "both", providerResponsive: true }),
    });
    expect(scenario.ok).toBe(true);

    // Writing the seed while the old Host is alive races with async migration/account refresh; write this case's data after the exit barrier.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        const { credentialsFile } = getE2EAppDataPaths();
        const credentials = JSON.parse(await readFile(credentialsFile, "utf8")) as Record<
          string,
          string
        >;
        for (const key of Object.keys(credentials)) {
          if (key.startsWith("oauth:") || key === "zcodejwttoken") delete credentials[key];
        }
        Object.assign(credentials, buildCnUnlinkedSessionCredentials());
        await writeFile(credentialsFile, JSON.stringify(credentials), "utf8");
        // The new account has no saved plan family or connection choice at all.
        const settingsFile = join(getE2EAppDataPaths().appDataDir, "setting.json");
        const settings = JSON.parse(await readFile(settingsFile, "utf8")) as Record<
          string,
          unknown
        >;
        delete settings.providerFamilyDomain;
        delete settings.providerFamilyConnectionSelections;
        settings.providerFamilyDomainMigrated = true;
        await writeFile(settingsFile, JSON.stringify(settings), "utf8");
      },
    });

    // A logged-in domestic account must return to the workspace after a restart, and must not be sent back to the login page by the startup gate.
    await browser.waitUntil(
      async () =>
        (await $('[data-testid="onboarding-page"]').isExisting()) ||
        (await $(`[data-testid="${TID_TASK_SETTINGS_BUTTON}"]`).isExisting()) ||
        (await $(`[data-testid="${TID_OAUTH_LOGIN_BUTTON}"]`).isDisplayed()),
      { timeout: 60_000, timeoutMsg: "重启后既没有工作区也没有登录页" },
    );
    expect(await $(`[data-testid="${TID_OAUTH_LOGIN_BUTTON}"]`).isDisplayed()).toBe(false);
    await skipOccupationOnboardingIfPresent();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60_000);
    // Diagnostic evidence: the startup gate depends on the persisted providerFamilyDomain; record the real value after this case starts.
    await writeFile(
      await artifactPath("cn-unlinked-startup-settings.json"),
      JSON.stringify(
        {
          providerFamilyDomain: (await readSettings()).providerFamilyDomain ?? null,
          loginEntryVisible: await $(`[data-testid="${TID_OAUTH_LOGIN_BUTTON}"]`).isExisting(),
        },
        null,
        2,
      ),
    );

    // Precondition: the profile has explicitly returned "no association", and the account's usable family is empty.
    await waitForMockRequest(
      upstream,
      (request) =>
        request.path === "/api/v1/oauth/profile" &&
        request.headers.authorization === `Bearer ${CN_UNLINKED_E2E_SPARK_JWT}`,
      "启动后台补关联没有查询 profile",
    );
    const availability = await readAccountAvailability();
    expect(availability).toMatchObject({ loginProvider: "zai_cn", families: [] });

    // Host account state: BigModel Start is available and current; paid plans still require associated material.
    await browser.waitUntil(
      async () =>
        (await readAccountState(ids.bigmodelStartPlan))?.availability === "available" &&
        (await readAccountState(ids.bigmodelStartPlan))?.current === true,
      {
        timeout: 30_000,
        timeoutMsg: `BigModel Start 未变为可用当前项: ${JSON.stringify(
          await readAccountState(ids.bigmodelStartPlan),
        )}`,
      },
    );
    expect(await readAccountState(ids.zaiStartPlan)).toMatchObject({
      availability: "unavailable",
      unavailableReason: "not-connected",
    });
    expect(await readAccountState(ids.bigmodelIndividualCodingPlan)).toMatchObject({
      availability: "unavailable",
      unavailableReason: "not-connected",
    });

    // Start consumes only the Spark JWT; the China-region upstream OAuth token must not appear in any business request.
    const requests = await readMockRequests(upstream);
    expect(
      requests.some(
        (request) =>
          request.path === "/api/v1/zcode-plan/billing/balance" &&
          request.headers.authorization === `Bearer ${CN_UNLINKED_E2E_SPARK_JWT}`,
      ),
    ).toBe(true);
    expect(
      requests.filter((request) =>
        request.headers.authorization?.includes(CN_UNLINKED_E2E_UPSTREAM_TOKEN),
      ),
    ).toEqual([]);

    // Runtime authentication: same as model calls, resolve the current credential by the Provider's static Start access constraints.
    const usage = await readStartUsageSnapshot(ids.bigmodelStartPlan);
    expect(usage.unavailableReason ?? null).toBeNull();

    // Settings page: the Zhipu group shows only one Start Plan (BigModel), and no longer requires login.
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"));
    const bigmodelStartNav = testId(
      TID_MODEL_PROVIDER_NAV_ITEM,
      `coding-plan:${ids.bigmodelStartPlan}`,
    );
    const zaiStartNav = testId(TID_MODEL_PROVIDER_NAV_ITEM, `coding-plan:${ids.zaiStartPlan}`);
    await $(`[data-testid="${bigmodelStartNav}"]`).waitForDisplayed({ timeout: 15_000 });
    expect(await $(`[data-testid="${zaiStartNav}"]`).isExisting()).toBe(false);
    await clickTestIdByDom(bigmodelStartNav);
    expect(await $(`[data-testid="${TID_OAUTH_LOGIN_BUTTON}"]`).isExisting()).toBe(false);
    await browser.saveScreenshot(await artifactPath("cn-unlinked-start-plan-settings.png"));
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);

    // Composer: the BigModel Start model is selectable, and the selection lands exactly on the Start Provider.
    await selectRegistryProviderModelById("GLM-5.3", {
      providerId: ids.bigmodelStartPlan,
      includePlainModelFallback: false,
    });
    expect(await getV4ModelConfig()).toMatchObject({
      provider: ids.bigmodelStartPlan,
      model: "GLM-5.3",
    });
  });
});

async function artifactPath(name: string): Promise<string> {
  // The artifact directory may not have been created yet; make sure it exists before screenshots and diagnostic JSON are written.
  const dir = join(
    process.env.SPARK_E2E_ARTIFACT_DIR || join(process.cwd(), ".e2e-artifacts"),
    "start-plan-cn-unlinked",
  );
  await mkdir(dir, { recursive: true });
  return join(dir, name);
}

async function readMockRequests(upstream: string): Promise<MockRequest[]> {
  const response = await fetch(`${upstream}/__e2e/coding-plan/requests`);
  return ((await response.json()) as { requests: MockRequest[] }).requests;
}

async function waitForMockRequest(
  upstream: string,
  predicate: (request: MockRequest) => boolean,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(async () => (await readMockRequests(upstream)).some(predicate), {
    timeout: 30_000,
    timeoutMsg,
  });
}

async function readAccountAvailability(): Promise<{
  loginProvider: string | null;
  families: string[];
} | null> {
  return browser.execute(async (id) => {
    const element = document.querySelector(`[data-testid="${id}"]`);
    if (!element) return null;
    let fiber = (element as any)[
      Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
    ];
    while (fiber) {
      const value = fiber.memoizedProps?.value;
      const services = value?.oauthService ? value : fiber.memoizedProps?.services;
      if (services?.oauthService) return services.oauthService.getAccountAvailability();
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

async function readStartUsageSnapshot(providerId: string): Promise<{
  unavailableReason?: string | null;
}> {
  return browser.execute(
    async (id, targetProviderId) => {
      const element = document.querySelector(`[data-testid="${id}"]`)!;
      let fiber = (element as any)[
        Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
      ];
      while (fiber) {
        const value = fiber.memoizedProps?.value;
        const services = value?.usageStatsService ? value : fiber.memoizedProps?.services;
        if (services?.usageStatsService) {
          const snapshot = await services.usageStatsService.getEntitlementSnapshot({
            preferredProviderId: targetProviderId,
            // The same static constraint as the Provider config; Host must resolve the Start access identity by the current login.
            accountAccess: { type: "zhipu-account", accountType: "bigmodel", mode: "start-plan" },
            includeSubscription: true,
            requirePreferredProvider: true,
          });
          return { unavailableReason: snapshot?.unavailableReason ?? null };
        }
        fiber = fiber.return;
      }
      throw new Error("Missing usage services");
    },
    TID_LOGIN_TRIGGER,
    providerId,
  );
}
