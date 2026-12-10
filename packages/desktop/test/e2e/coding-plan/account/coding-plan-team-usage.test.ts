import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BUILTIN_MODEL_PROVIDER_IDS, type ProviderFamilyConnectionSelection } from "@spark/shared";
import {
  TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM,
  TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_LOGIN_TRIGGER,
  TID_CHAT_CONTEXT_USAGE_TRIGGER,
  TID_SETTINGS_USAGE_TAB,
  TID_SIDEBAR_CODING_PLAN_USAGE_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_V4_MODEL_CONFIG,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  quitElectronAppGracefully,
  readModelProviders,
  waitForDefaultWorkspaceReady,
  waitForWorkspaceApp,
} from "#e2e/helpers/desktop-app";
import { waitForProviderConfigPolling } from "#e2e/helpers/provider-config-polling";
import { selectRegistryProviderModelById, UPSTREAM_MODEL } from "#e2e/helpers/upstream-provider";
import { seedPersistedModelSelection } from "#e2e/helpers/model-provider-restart";
import { sel } from "#e2e/helpers/selectors";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";

// Reason for the fix: WDIO injects an isolated HOME for each run, but os.homedir() in a Node process does not
// change dynamically with the environment variable. Keeping homedir() would write the scenario setup and provider seed into the dev machine's
// ~/.spark, while Electron reads this run's isolated HOME; also the new Personal Config file name is
// provider_config.json, not the old config.json. Reuse the desktop-app path contract uniformly, to ensure that
// what the test writes and what the app reads are the same fixture.
const E2E_APP_DATA_PATHS = getE2EAppDataPaths();
const E2E_STORAGE_ROOT = E2E_APP_DATA_PATHS.storageRoot;
const SETTINGS_FILE = join(E2E_APP_DATA_PATHS.appDataDir, "setting.json");
const CREDENTIALS_FILE = E2E_APP_DATA_PATHS.credentialsFile;
const TEAM_PLAN_KEY = "team:bigmodel:product-team-a:org-team-a:proj-team-a";
// Reason for the fix: the grouping key of a Composer team row is the full connection identity (composerConnectionKey),
// not registry-provider:<id>; choosing a team model with the default key would not find the group in the preparation stage.
const TEAM_PLAN_GROUP_KEY = JSON.stringify([
  "bigmodel",
  "team-coding-plan",
  "product-team-a",
  "org-team-a",
  "proj-team-a",
]);
const PERSONAL_PLAN_KEY = "account:bigmodel-individual-coding-plan";
const PERSONAL_PLAN_CONNECTION_KEY = `coding-plan:${PERSONAL_PLAN_KEY}`;
const BIGMODEL_ACCOUNT_NAV_KEY = `preset:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan}`;
// Consistent with this round's Builtin catalog; the old GLM-5.2 is no longer among the selectable models of the Account Provider.
const BIGMODEL_E2E_MODEL = "GLM-5.3";

type CodingPlanScenario = "personalOnly" | "teamOnly" | "both";
type CodingPlanFaultMode =
  | "none"
  | "optionalActivity"
  | "quotaBusinessFailure"
  | "quotaFailure"
  | "startBalance"
  | "startBalanceFailure"
  | "unavailableTeam"
  | "expiredTeam"
  | "twoTeams";
type CodingPlanResetScenario =
  | "none"
  | "emptyThenGrant"
  | "existingMultiple"
  | "fiveHourUse"
  | "multiFiveHourUse"
  | "multiFiveHourUseLagging"
  | "urgentOpportunity"
  | "weekToggle";

describe("Team Plan 设置与使用统计 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CTP-13: Start balance 限流显示重试，恢复后展示套餐", async function () {
    this.timeout(120000);
    const evidenceDir =
      process.env.SPARK_E2E_ARTIFACT_DIR || join(process.cwd(), ".e2e-artifacts", "coding-plan");
    await mkdir(evidenceDir, { recursive: true });
    await prepareScenario(
      "personalOnly",
      BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan,
      "startBalanceFailure",
    );
    await openModelProviderSettings();
    await clickVisibleTestIdByDom(
      testId(
        TID_MODEL_PROVIDER_NAV_ITEM,
        `coding-plan:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan}`,
      ),
      {
        timeout: 10000,
        timeoutMsg: "BigModel 入口缺失",
      },
    );
    await assertBodyTextIncludesAny(["Retry", "重试"]);
    await assertBodyTextIncludesAny(["Fetch failed", "获取失败"]);
    await browser.saveScreenshot(join(evidenceDir, "coding-plan-start-failure.png"));
    await assertBodyTextExcludes([
      "Could not verify Coding Plan entitlement. Connect again and retry.",
      "暂时无法确认 Coding Plan 权益，请重新连接后再试。",
    ]);
    await setMockScenario("personalOnly", "startBalance");
    // A failure result also has a clear one-second reuse window; verify the user's retry recovery after the window ends.
    await browser.pause(1000);
    await clickVisibleButtonByText(["Retry", "重试"]);
    // GLM-5-Turbo has been retired; after recovery assert by the current model returned by the shared Start balance.
    await assertBodyTextIncludes(["GLM-5.3"]);
    await browser.waitUntil(
      async () =>
        !(await browser.execute(() => document.body.innerText)).match(/Fetch failed|获取失败/),
      { timeout: 15000, timeoutMsg: "重试后失败状态未恢复" },
    );
    await browser.saveScreenshot(join(evidenceDir, "coding-plan-start-recovered.png"));
  });

  it("CTP-01: 登录后不进入设置页也应获取 Team Plan pricing", async function () {
    this.timeout(90000);

    await prepareScenario("both", TEAM_PLAN_KEY);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);

    await waitForMockRequest(
      (request) => request.path.endsWith("/subscription/enterprise/v2/pricing"),
      "未在不进入设置页时请求企业套餐 pricing",
    );
    await expect($(sel(TID_SETTINGS_PAGE))).not.toBeDisplayed();
  });

  it("CTP-02: 设置页连接方式应展示个人 Coding Plan 和 Team Plan", async function () {
    this.timeout(120000);

    await prepareScenario("both", PERSONAL_PLAN_KEY);
    await openModelProviderSettings();
    await clickVisibleTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, BIGMODEL_ACCOUNT_NAV_KEY), {
      timeout: 30000,
      timeoutMsg: "BigModel 供应商导航项没有出现",
    });
    await assertConnectionModeOptionsInclude([
      {
        key: PERSONAL_PLAN_CONNECTION_KEY,
        labels: ["Individual Plan", "个人套餐"],
      },
      { key: TEAM_PLAN_KEY, labels: ["Team Org"] },
    ]);

    await selectConnectionModeOptionByTestId(
      testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, TEAM_PLAN_KEY),
      "Team Org",
    );
    await browser.waitUntil(
      async () => {
        const settings = await readSettings();
        const selection = settings.providerFamilyConnectionSelections?.bigmodel;
        return (
          selection?.kind === "team-coding-plan" &&
          selection.productId === "product-team-a" &&
          selection.organizationId === "org-team-a" &&
          selection.projectId === "proj-team-a"
        );
      },
      {
        timeout: 15000,
        timeoutMsg: "选择 Team Plan 后没有写入结构化 BigModel connection selection",
      },
    );
  });

  for (const empty of [false, true]) {
    it(`CTP-${empty ? 26 : 25}: 未登录${empty ? "无 Provider 直接打开设置" : "API 正常选择且无团队登录错误"}`, async function () {
      this.timeout(240000);
      await prepareScenario("both", PERSONAL_PLAN_KEY, "none", "none", "en-US", true);
      for (const width of [1100, 390]) {
        for (const theme of ["zai-light", "zai-dark"] as const) {
          const disabledProviders = await browser.execute(async (remove) => {
            const element = document.querySelector('[data-testid="v4-model-config"]')!;
            let fiber = (element as any)[
              Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
            ];
            let service: any;
            while (fiber && !service) {
              service =
                fiber.memoizedProps?.value?.providerSettingsService ??
                fiber.memoizedProps?.services?.providerSettingsService;
              fiber = fiber.return;
            }
            if (!service) throw new Error("ProviderSettingsService not found");
            const disabledProviders: { providerId: string; config: Record<string, unknown> }[] = [];
            if (remove) {
              const view = await service.getView();
              for (const provider of view.providers) {
                if (provider.effectiveConfig.access?.type !== "zhipu-account" && provider.enabled) {
                  await service.savePersonalProviderOverlay(
                    provider.providerId,
                    provider.personalConfig ?? {},
                    { enabled: false },
                  );
                  // The save interface replaces the whole Overlay, and an empty object would wipe the custom API config.
                  disabledProviders.push({
                    providerId: provider.providerId,
                    config: provider.personalConfig ?? {},
                  });
                }
              }
            }
            await service.refresh("e2e-logged-out-composer");
            return disabledProviders;
          }, empty);
          await setRendererViewport(width, 850);
          await setSettingsTheme(theme);
          if (empty) {
            await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
            await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
            expect(
              await browser.execute(
                () => document.querySelector("[data-composer-model-list]") === null,
              ),
            ).toBe(true);
            await clickVisibleTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15000 });
            // The empty config belongs only to this layout; restore the fixture, to avoid the next launch being taken over by the empty-config onboarding.
            await browser.execute(async (providers) => {
              const element = document.querySelector('[data-testid="v4-model-config"]')!;
              let fiber = (element as any)[
                Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
              ];
              let service: any;
              while (fiber && !service) {
                service =
                  fiber.memoizedProps?.value?.providerSettingsService ??
                  fiber.memoizedProps?.services?.providerSettingsService;
                fiber = fiber.return;
              }
              if (!service) throw new Error("ProviderSettingsService not found");
              for (const provider of providers)
                await service.savePersonalProviderOverlay(provider.providerId, provider.config, {
                  enabled: true,
                });
            }, disabledProviders);
          } else {
            await selectRegistryProviderModelById(UPSTREAM_MODEL, {
              providerId: process.env.E2E_PROVIDER_ID,
            });
            await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
            expect(
              await browser.execute(
                () =>
                  document.querySelector("[data-composer-model-list]")?.textContent?.length ?? 0,
              ),
            ).toBeGreaterThan(0);
            expect(
              await browser.execute(() =>
                document.body.textContent?.includes("coding_plan_oauth_required"),
              ),
            ).toBe(false);
            await browser.keys("Escape");
          }
        }
      }
      await clearRendererViewport();
    });
  }

  it("CTP-30: 个人团队切换列表无横向溢出，保留纵向滚动", async function () {
    this.timeout(240000);
    try {
      for (const width of [1100, 390])
        for (const theme of ["zai-light", "zai-dark"] as const) {
          await prepareScenario("both", PERSONAL_PLAN_KEY);
          await setRendererViewport(width, 850);
          await setSettingsTheme(theme);
          await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
          await browser.execute(() => {
            const samples: { client: number; scroll: number }[] = [];
            const record = () => {
              for (const list of document.querySelectorAll<HTMLElement>(
                "[data-composer-provider-list]",
              ))
                if (list.getBoundingClientRect().width > 0)
                  samples.push({ client: list.clientWidth, scroll: list.scrollWidth });
            };
            const observer = new MutationObserver(record);
            observer.observe(document.body, { subtree: true, childList: true, attributes: true });
            Object.assign(window, {
              __providerWidthProbe: { samples, stop: () => observer.disconnect() },
            });
          });
          for (const [label, providerId] of [
            ["BigModel Team Org", BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan],
            ["BigModel Individual", BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan],
          ]) {
            await $('[data-testid="composer-provider-trigger"]').waitForClickable({
              timeout: 15000,
            });
            await $('[data-testid="composer-provider-trigger"]').click();
            const row = $('[aria-label="' + label + '"]');
            await row.waitForDisplayed({ timeout: 15000 });
            // Reason: the negative-margin divider exceeds the scroll list by 4px; the actual layout size is what proves there is no horizontal overflow.
            const geometry = await browser.execute(() => {
              const list = document.querySelector<HTMLElement>("[data-composer-provider-list]")!;
              const before = { client: list.clientWidth, scroll: list.scrollWidth };
              const style = list.getAttribute("style");
              // The current catalog may have only two items; a fixed 96px does not overflow, and cannot verify vertical scrolling.
              const rows = list.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
              if (rows.length < 2) throw new Error("滚动夹具至少需要两个 Provider");
              list.style.maxHeight = `${rows[0]!.getBoundingClientRect().height}px`;
              const vertical = list.scrollHeight > list.clientHeight;
              list.scrollTop = 10;
              const scrolled = list.scrollTop > 0;
              list.scrollTop = 0;
              if (style === null) list.removeAttribute("style");
              else list.setAttribute("style", style);
              return { ...before, vertical, scrolled };
            });
            expect(geometry.scroll).toBeLessThanOrEqual(geometry.client);
            expect(geometry.vertical && geometry.scrolled).toBe(true);
            await row.click();
            await browser.waitUntil(
              async () =>
                (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) === providerId,
              { timeout: 15000 },
            );
          }
          const samples = await browser.execute(() => {
            const probe = (window as any).__providerWidthProbe;
            probe.stop();
            return probe.samples as { client: number; scroll: number }[];
          });
          await writeFile(
            join(process.env.SPARK_E2E_ARTIFACT_DIR!, `provider-width-${width}-${theme}.json`),
            JSON.stringify(samples, null, 2),
          );
          expect(samples.length).toBeGreaterThan(0);
          expect(samples.every((sample) => sample.scroll <= sample.client)).toBe(true);
          await browser.keys("Escape");
        }
    } finally {
      await browser.execute(() => (window as any).__providerWidthProbe?.stop());
      await clearRendererViewport();
    }
  });

  it("CTP-27: 登录加载团队后登出，不保留旧组织目录", async function () {
    this.timeout(240000);
    try {
      for (const width of [1100, 390])
        for (const theme of ["zai-light", "zai-dark"] as const) {
          await prepareScenario("both", PERSONAL_PLAN_KEY);
          await setRendererViewport(width, 850);
          await setSettingsTheme(theme);
          await selectRegistryProviderModelById(UPSTREAM_MODEL, {
            providerId: process.env.E2E_PROVIDER_ID,
          });
          await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
          await $('[data-testid="composer-provider-trigger"]').click();
          await $('[aria-label="BigModel Team Org"]').waitForClickable({ timeout: 15000 });
          await $('[aria-label="BigModel Team Org"]').click();
          await browser.waitUntil(
            async () =>
              (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
              BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
            { timeout: 15000 },
          );
          await browser.keys("Escape");
          const usageTrigger = await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER));
          await usageTrigger.waitForDisplayed({ timeout: 15000 });
          await usageTrigger.moveTo();
          await browser.waitUntil(
            async () =>
              (await readComposerTeamUsageSource())?.startsWith("team:bigmodel:") === true,
            { timeout: 15000, timeoutMsg: "团队用量来源未加载" },
          );
          await browser.keys("Escape");
          await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
          await $('[data-testid="composer-provider-trigger"]').click();
          await $('[aria-label="BigModel Team Org"]').waitForDisplayed({ timeout: 15000 });
          // Keep the same Renderer mounted: a restart would wipe the in-memory cache, and could not verify the logout cleanup boundary.
          await installConnectionBoundaryProbe("logout");
          await browser.waitUntil(
            async () => !(await $('[aria-label="BigModel Team Org"]').isExisting()),
            { timeout: 15000, timeoutMsg: "登出后仍显示上一账号组织" },
          );
          await browser.keys("Escape");
          await browser.waitUntil(async () => (await readComposerTeamUsageSource()) === null, {
            timeout: 5000,
            timeoutMsg: "Provider 刷新前旧团队用量仍可见",
          });
          await browser.execute(async () => {
            await (window as any).__logoutBoundaryRelease();
          });
          await selectRegistryProviderModelById(UPSTREAM_MODEL, {
            providerId: process.env.E2E_PROVIDER_ID,
          });
          await browser.saveScreenshot(
            join(process.env.SPARK_E2E_ARTIFACT_DIR!, "logout-" + width + "-" + theme + ".png"),
          );
        }
    } finally {
      const diagnostic = await browser.execute(() => (window as any).__logoutBoundaryAuth?.());
      await writeFile(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, "logout-boundary.json"),
        JSON.stringify({ auth: diagnostic, source: await readComposerTeamUsageSource() }),
      );
      await browser.execute(async () => {
        await (window as any).__logoutBoundaryRelease?.();
      });
      await clearRendererViewport();
    }
  });

  for (const mode of ["cas", "mismatch", "refresh-failure"] as const) {
    it(
      "CTP-" +
        (mode === "cas" ? "28" : mode === "mismatch" ? "29" : "31") +
        ": " +
        mode +
        " 冲突解除锁并允许重试",
      async function () {
        this.timeout(120000);
        await prepareScenario(
          "both",
          mode === "refresh-failure" ? TEAM_PLAN_KEY : PERSONAL_PLAN_KEY,
          mode === "refresh-failure" ? "twoTeams" : "none",
        );
        const targetRow =
          mode === "refresh-failure"
            ? '[aria-label="BigModel Active Team"]'
            : '[aria-label="BigModel Team Org"]';
        await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
        await $('[data-testid="composer-provider-trigger"]').click();
        await $(targetRow).waitForClickable({ timeout: 15000 });
        await installConnectionBoundaryProbe(mode);
        try {
          // The port replacement triggers a real catalog re-read; wait for it to finish, then start the command under test from the normal menu.
          await browser.keys("Escape");
          await browser.keys("Escape");
          // SessionPane is the memo owner; editing the draft makes it re-read the injected service port, without sending a model request.
          await $(sel(TID_V4_COMPOSER_INPUT)).click();
          await browser.keys("E2E_CONNECTION_BOUNDARY");
          if (mode === "refresh-failure") {
            // A draft re-render after port injection restores the default Provider; first establish the Team starting point with the real menu,
            // otherwise what is actually tested becomes the first-read failure of API → Team, not the display refresh failure of the same Provider.
            await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
            await $('[data-testid="composer-provider-trigger"]').click();
            await $('[aria-label="BigModel Team Org"]').waitForClickable({ timeout: 15000 });
            await $('[aria-label="BigModel Team Org"]').click();
            await browser.waitUntil(
              async () =>
                (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
                BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
              { timeout: 15000, timeoutMsg: "起点未进入团队 Provider" },
            );
            // This case requires the old ready to be already displayed; when only providerId is ready, capabilities may still be in first hydration.
            // First wait for real model capabilities, to avoid mistaking a startup hydration failure for a "display re-read failure of a stable connection".
            await browser.waitUntil(
              async () =>
                (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought-levels"))
                  ?.split(",")
                  .includes("max") === true,
              { timeout: 15000, timeoutMsg: "起点团队模型能力尚未水合" },
            );
            await browser.keys("Escape");
            await browser.keys("Escape");
          }
          await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
          await $('[data-testid="composer-provider-trigger"]').waitForClickable({ timeout: 15000 });
          await $('[data-testid="composer-provider-trigger"]').click();
          await $(targetRow).waitForClickable({ timeout: 15000 });
          await browser.execute(() => (window as any).__connectionBoundaryProbe.arm());
          await $(targetRow).click();
          if (mode === "mismatch") {
            await browser.waitUntil(
              async () =>
                (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
                "e2e-upstream",
              { timeout: 15000, timeoutMsg: "展示 owner 未投影冲突选择" },
            );
            // A display conflict changes the current Provider, and the root menu may remount as a result; reopen the normal entry to check the error.
            await browser.keys("Escape");
            await browser.keys("Escape");
            await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
          }
          await $('[role="alert"]').waitForDisplayed({ timeout: 15000 });
          expect(await $('[data-testid="composer-provider-loading"]').isExisting()).toBe(false);
          const trace = await browser.execute(
            () => (window as any).__connectionBoundaryProbe.trace,
          );
          expect(trace.length).toBeGreaterThan(0);
          await writeFile(
            join(process.env.SPARK_E2E_ARTIFACT_DIR!, "connection-" + mode + ".json"),
            JSON.stringify(trace, null, 2),
          );
          if (mode === "cas")
            expect((await readSettings()).providerFamilyConnectionSelections?.zai).toEqual({
              kind: "individual-coding-plan",
            });
        } finally {
          const diagnostics = await browser.execute(() => {
            const probe = (window as any).__connectionBoundaryProbe;
            const element = document.querySelector(
              '[data-testid="v4-model-config"]',
            ) as HTMLElement;
            return {
              trace: probe.trace,
              config: element?.dataset,
              alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(
                (e) => e.textContent,
              ),
            };
          });
          await writeFile(
            join(process.env.SPARK_E2E_ARTIFACT_DIR!, "boundary-" + mode + ".json"),
            JSON.stringify(diagnostics, null, 2),
          );
          await browser.execute((mode) => {
            const probe = (window as any).__connectionBoundaryProbe;
            if (mode === "refresh-failure") probe.recover();
            else probe.restore();
          }, mode);
        }
        await browser.keys("Escape");
        await browser.keys("Escape");
        if (mode !== "refresh-failure") {
          await $(sel(TID_V4_COMPOSER_INPUT)).click();
          await browser.keys("E2E_CONNECTION_RETRY");
        }
        await clickVisibleTestIdByDom(TID_CHAT_MODEL_SELECT_TRIGGER, { timeout: 15000 });
        const trigger = $('[data-testid="composer-provider-trigger"]');
        await trigger.waitForClickable({ timeout: 15000 });
        await trigger.click();
        await $(targetRow).waitForClickable({ timeout: 15000 });
        await $(targetRow).click();
        await browser.waitUntil(
          async () =>
            (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
            BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
          { timeout: 15000 },
        );
        if (mode === "refresh-failure") {
          await browser.waitUntil(
            async () =>
              browser.execute(() =>
                (window as any).__connectionBoundaryProbe.trace.some(
                  (entry: any) => entry.phase === "obsolete-started",
                ),
              ),
            { timeout: 15000 },
          );
          await browser.execute(() => (window as any).__connectionBoundaryProbe.supersede());
          await browser.waitUntil(
            async () =>
              browser.execute(() =>
                (window as any).__connectionBoundaryProbe.trace.some(
                  (entry: any) => entry.phase === "presentation-recovered",
                ),
              ),
            { timeout: 15000 },
          );
          await browser.execute(() => (window as any).__connectionBoundaryProbe.rejectObsolete());
        }
        if (mode === "refresh-failure")
          await browser.waitUntil(
            async () =>
              browser.execute(() =>
                (window as any).__connectionBoundaryProbe.trace.some(
                  (entry: any) => entry.phase === "presentation-recovered",
                ),
              ),
            { timeout: 15000, timeoutMsg: "同连接重试没有请求展示重读" },
          );
        await browser.waitUntil(
          async () => !(await $('[data-testid="composer-provider-loading"]').isExisting()),
          { timeout: 15000 },
        );
        expect(await $('[role="alert"]').isExisting()).toBe(false);
        await browser.keys("Escape");
        if (mode === "refresh-failure") {
          const trace = await browser.execute(
            () => (window as any).__connectionBoundaryProbe.trace,
          );
          const recoveredAt = trace.findIndex((entry: any) => entry.phase === "fault-recovered");
          expect(
            trace.slice(recoveredAt + 1).some((entry: any) => entry.phase === "target-event"),
          ).toBe(false);
          // The cold-start catalog refresh count is not a contract; recovery must read the revision synced this time, and not hard-code 2.
          const synchronized = trace.findLast(
            (entry: any) => entry.phase === "target-synchronized",
          );
          expect(synchronized).toBeDefined();
          expect(
            trace.some(
              (entry: any) =>
                entry.phase === "presentation-recovered" &&
                entry.revision === synchronized.revision,
            ),
          ).toBe(true);
          await writeFile(
            join(process.env.SPARK_E2E_ARTIFACT_DIR!, "connection-retry-no-event.json"),
            JSON.stringify(trace, null, 2),
          );
          await browser.execute(() => (window as any).__connectionBoundaryProbe.restore());
        }
      },
    );
  }

  it("CTP-24: Composer 仅隐藏过期团队，其他有效团队可切换", async function () {
    this.timeout(240000);
    // The availability of a shared Provider describes only the current team; every layout starts from an expired team, to verify the real switch.
    try {
      for (const width of [1100, 390]) {
        for (const theme of ["zai-light", "zai-dark"] as const) {
          await prepareScenario("both", TEAM_PLAN_KEY, "expiredTeam", "none", "en-US");
          const states = await browser.execute(async () => {
            const element = document.querySelector('[data-testid="v4-model-config"]')!;
            let fiber = (element as any)[
              Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
            ];
            let service: any;
            while (fiber && !service) {
              service =
                fiber.memoizedProps?.value?.providerSettingsService ??
                fiber.memoizedProps?.services?.providerSettingsService;
              fiber = fiber.return;
            }
            if (!service) throw new Error("ProviderSettingsService not found");
            const view = await service.refresh("e2e-expired-team");
            return view.providers.map((provider: any) => ({
              id: provider.providerId,
              state: provider.accountState?.availability,
            }));
          });
          expect(
            states.find(
              (provider: { id: string; state?: string }) =>
                provider.id === BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
            )?.state,
          ).toBe("unavailable");
          await setRendererViewport(width, 850);
          await setSettingsTheme(theme);
          const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
          await trigger.waitForClickable({ timeout: 30000 });
          await trigger.click();
          const connection = $('[data-testid="composer-provider-trigger"]');
          await connection.waitForDisplayed({ timeout: 15000 });
          await connection.click();
          await $("[data-composer-provider-list]").waitForDisplayed({ timeout: 10000 });
          expect(await $('[aria-label="BigModel Team Org"]').isExisting()).toBe(false);
          const activeTeam = $('[aria-label="BigModel Active Team"]');
          await activeTeam.waitForClickable({ timeout: 15000 }).catch(async (cause) => {
            const menu = await browser.execute(() => {
              const element = document.querySelector('[data-testid="v4-model-config"]')!;
              let fiber = (element as any)[
                Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
              ];
              while (fiber && !fiber.memoizedProps?.composerOptions) fiber = fiber.return;
              return {
                text: document.querySelector("[data-composer-provider-list]")?.textContent,
                groups: fiber?.memoizedProps?.composerOptions?.providerMenu?.groups?.map(
                  (g: any) => ({ key: g.key, badge: g.labelBadge }),
                ),
              };
            });
            throw new Error(`有效团队缺失：${JSON.stringify(menu)}`, { cause });
          });
          await activeTeam.click();
          await browser.waitUntil(
            async () => {
              const selection = (await readSettings()).providerFamilyConnectionSelections?.bigmodel;
              return (
                selection?.kind === "team-coding-plan" &&
                selection.organizationId === "org-team-b" &&
                selection.projectId === "proj-team-b"
              );
            },
            { timeout: 15000, timeoutMsg: "有效团队完整身份未写入" },
          );
          await browser.waitUntil(
            async () =>
              (await connection.getText()).includes("Active Team") &&
              (await connection.getAttribute("aria-busy")) !== "true",
            { timeout: 30000, timeoutMsg: "有效团队切换未完成" },
          );
          await browser.keys("Escape");
          await browser.keys("Escape");
        }
      }
    } finally {
      await clearRendererViewport();
    }
  });

  it("CTP-20: Composer 供应商列表直接展示团队，切换更新实际身份", async function () {
    this.timeout(120000);
    await prepareScenario("both", PERSONAL_PLAN_KEY, "unavailableTeam");
    // An independent replay cannot depend on the draft left by earlier cases; connection settings are not equal to the Composer model selection intent.
    await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
      includePlainModelFallback: false,
      providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    });
    const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
    await trigger.waitForClickable({ timeout: 30000 });
    await trigger.click();
    const connection = $('[data-testid="composer-provider-trigger"]');
    await connection.waitForDisplayed({ timeout: 15000 });
    expect(await $('[data-testid="composer-provider-trigger"]').getText()).toContain("BigModel");
    expect(await $('[data-testid="composer-connection-trigger"]').isExisting()).toBe(false);
    const slider = $('[data-testid="composer-thought-slider"]');
    await slider.waitForDisplayed({ timeout: 10000 });
    await slider.click();
    await browser.keys("Home");
    await browser.keys("ArrowRight");
    await browser.waitUntil(
      async () => Boolean(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")),
      { timeout: 10000 },
    );
    const chosenThought = await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought");
    await browser.execute(() => {
      const samples: unknown[] = [];
      const record = () => {
        const config = document.querySelector('[data-testid="v4-model-config"]');
        const slider = document.querySelector('[data-testid="composer-thought-slider"]');
        samples.push({
          at: performance.now(),
          provider: config?.getAttribute("data-provider"),
          thought: config?.getAttribute("data-thought"),
          levels: config?.getAttribute("data-thought-levels"),
          effort: slider?.getAttribute("aria-valuetext"),
          title: document.querySelector('[data-testid="composer-provider-trigger"]')?.textContent,
          loading: Boolean(document.querySelector('[data-testid="composer-provider-loading"]')),
          busy: document
            .querySelector('[data-testid="composer-provider-trigger"]')
            ?.getAttribute("aria-busy"),
        });
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      Object.assign(window, {
        __composerSwitchProbe: { samples, stop: () => observer.disconnect() },
      });
      record();
    });
    await connection.click();
    const team = $('[aria-label="BigModel Team Org"]');
    await team.waitForDisplayed({ timeout: 10000 });
    expect(await $('[aria-label="BigModel Unavailable Team"]').isExisting()).toBe(false);
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "composer-connections-before.png"),
    );
    await team.click();
    await browser.waitUntil(
      async () =>
        (await readSettings()).providerFamilyConnectionSelections?.bigmodel?.kind ===
        "team-coding-plan",
      { timeout: 15000 },
    );
    await browser.waitUntil(
      async () =>
        (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
        BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
      { timeout: 15000 },
    );
    expect(await trigger.getAttribute("aria-expanded")).toBe("true");
    await connection.waitForClickable({ timeout: 15000 });
    const samples = await browser.execute(() => {
      const probe = (
        window as unknown as { __composerSwitchProbe: { samples: unknown[]; stop: () => void } }
      ).__composerSwitchProbe;
      probe.stop();
      return probe.samples;
    });
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "composer-switch-state.json"),
      JSON.stringify(samples, null, 2),
    );
    expect(samples.some((sample) => (sample as { loading?: boolean }).loading)).toBe(true);
    expect(
      samples
        .filter((sample) => (sample as { loading?: boolean }).loading)
        .every((sample) => (sample as { busy?: string }).busy === "true"),
    ).toBe(true);
    expect(await $('[data-testid="composer-provider-loading"]').isExisting()).toBe(false);
    // Regression fix: looking only at the final value would miss the intermediate clearing/control shrinking triggered by re-selecting a model; check the whole DOM timeline.
    expect(
      samples.every((sample) => {
        const state = sample as { thought?: string; effort?: string; levels?: string };
        return state.thought === chosenThought && Boolean(state.effort) && Boolean(state.levels);
      }),
    ).toBe(true);
    expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).toBe(chosenThought);

    await connection.click();
    const selectedTeam = $('[aria-label="BigModel Team Org"]');
    await selectedTeam.waitForDisplayed({ timeout: 10000 });
    expect(await selectedTeam.getAttribute("aria-checked")).toBe("true");
    expect(await connection.getText()).toContain("Team Org");
    expect((await readSettings()).providerFamilyConnectionSelections?.bigmodel).toEqual({
      kind: "team-coding-plan",
      productId: "product-team-a",
      organizationId: "org-team-a",
      projectId: "proj-team-a",
    });
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "composer-connections-team.png"),
    );
    const personal = $(
      `[data-model-provider-key="registry-provider:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan}"]`,
    );
    await personal.click();
    await browser.waitUntil(
      async () =>
        (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
        BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
      { timeout: 15000 },
    );
    await connection.waitForClickable({ timeout: 15000 });
    expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).toBe(chosenThought);
    expect((await readSettings()).providerFamilyConnectionSelections?.bigmodel?.kind).toBe(
      "individual-coding-plan",
    );
    await browser.keys("Escape");
  });

  for (const locale of ["zh-CN", "en-US"] as const) {
    it(`CTP-23: 团队激活时补充个人入口使用当前语言 ${locale}`, async function () {
      this.timeout(120000);
      await prepareScenario("both", TEAM_PLAN_KEY, "none", "none", locale);
      const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
      await trigger.waitForClickable({ timeout: 30000 });
      await trigger.click();
      const connection = $('[data-testid="composer-provider-trigger"]');
      await connection.click();
      const personalLabel = locale === "zh-CN" ? "个人" : "Individual";
      await $(`[aria-label="BigModel ${personalLabel}"]`).waitForDisplayed({ timeout: 10000 });
      expect(await $('[aria-label="BigModel Team Org"]').isDisplayed()).toBe(true);
      if (locale === "zh-CN")
        expect(await $('[aria-label="BigModel Individual"]').isExisting()).toBe(false);
      await browser.keys("Escape");
      await browser.keys("Escape");
    });
  }

  for (const direction of ["personal-to-team", "team-to-personal"] as const) {
    it(`CTP-22: 经过普通 API 切换账号连接后思考完整 ${direction}`, async function () {
      this.timeout(120000);
      const toTeam = direction === "personal-to-team";
      await prepareScenario("both", toTeam ? PERSONAL_PLAN_KEY : TEAM_PLAN_KEY);
      await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
        includePlainModelFallback: false,
        providerId: toTeam
          ? BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan
          : BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan,
        ...(toTeam ? {} : { providerGroupKey: TEAM_PLAN_GROUP_KEY }),
      });
      const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
      await trigger.waitForClickable({ timeout: 30000 });
      await trigger.click();
      const connection = $('[data-testid="composer-provider-trigger"]');
      await browser.execute(() => {
        let wasLoading = false;
        const read = () =>
          JSON.stringify({
            models: document.querySelector("[data-composer-model-list]")?.textContent,
            effort: document
              .querySelector('[data-testid="composer-thought-slider"]')
              ?.getAttribute("aria-valuetext"),
          });
        let previous = read();
        const probe = {
          count: 0,
          samples: [] as { loading: boolean; display: string; previous: string }[],
          stop: () => {},
        };
        const observer = new MutationObserver(() => {
          const loading = Boolean(
            document.querySelector('[data-testid="composer-provider-loading"]'),
          );
          if (loading && !wasLoading) probe.count++;
          const display = read();
          probe.samples.push({ loading, display, previous });
          if (!loading) previous = display;
          wasLoading = loading;
        });
        observer.observe(document.body, { subtree: true, childList: true, attributes: true });
        probe.stop = () => observer.disconnect();
        Object.assign(window, { __connectionLoadingProbe: probe });
      });
      await connection.click();
      // Use the Provider identity injected by the runner, and do not depend on removed old preset names.
      await $(
        `[data-composer-provider-list] [data-model-provider-key="registry-provider:${process.env.E2E_PROVIDER_ID}"]`,
      ).click();
      await browser.waitUntil(
        async () =>
          !(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider"))?.startsWith(
            "account:",
          ),
      );
      await connection.waitForClickable({ timeout: 15000 });
      expect(await browser.execute(() => (window as any).__connectionLoadingProbe.count)).toBe(1);
      await connection.click();
      await $(
        toTeam
          ? '[aria-label="BigModel Team Org"]'
          : `[data-model-provider-key="registry-provider:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan}"]`,
      ).click();
      await connection.waitForClickable({ timeout: 15000 });
      await browser.waitUntil(
        async () =>
          (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) ===
          (toTeam
            ? BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan
            : BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan),
        { timeout: 15000 },
      );
      expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).not.toBe("");
      expect(
        await $('[data-testid="composer-thought-slider"]').getAttribute("aria-valuetext"),
      ).not.toContain("—");
      const probe = await browser.execute(() => {
        const probe = (window as any).__connectionLoadingProbe;
        probe.stop();
        return { count: probe.count, samples: probe.samples };
      });
      await writeFile(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `connection-loading-${direction}.json`),
        JSON.stringify(probe, null, 2),
      );
      expect(probe.count).toBe(2);
      expect(await $('[role="alert"]').isExisting()).toBe(false);
      expect(
        probe.samples
          .filter((sample: any) => sample.loading)
          .every((sample: any) => sample.display === sample.previous),
      ).toBe(true);
      await browser.keys("Escape");
    });
  }

  for (const target of ["personal", "team"] as const) {
    it(`CTP-32: 经过普通 API 切回已生效连接不重写账号设置 ${target}`, async function () {
      // Root cause (ZCT-2118278184274395136): a plain API does not write plan settings, and on switching back the connection is already in effect;
      // the original implementation still saved once (version +1), so the remote workspace ran another round of Provisioning and waited for it to finish.
      this.timeout(120000);
      const toTeam = target === "team";
      const providerId = toTeam
        ? BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan
        : BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan;
      await prepareScenario("both", toTeam ? TEAM_PLAN_KEY : PERSONAL_PLAN_KEY);
      await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
        includePlainModelFallback: false,
        providerId,
        ...(toTeam ? { providerGroupKey: TEAM_PLAN_GROUP_KEY } : {}),
      });
      const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
      await trigger.waitForClickable({ timeout: 30000 });
      await trigger.click();
      const connection = $('[data-testid="composer-provider-trigger"]');
      await connection.click();
      await $(
        `[data-composer-provider-list] [data-model-provider-key="registry-provider:${process.env.E2E_PROVIDER_ID}"]`,
      ).click();
      await browser.waitUntil(
        async () =>
          !(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider"))?.startsWith(
            "account:",
          ),
        { timeout: 15000, timeoutMsg: "未切到普通 API" },
      );
      await connection.waitForClickable({ timeout: 15000 });
      // Take the baseline after the plain API switch completes; switching back to an already effective connection must not produce a new settings write.
      const before = await readSettings();
      await connection.click();
      await $(
        toTeam
          ? '[aria-label="BigModel Team Org"]'
          : `[data-model-provider-key="registry-provider:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan}"]`,
      ).click();
      await browser.waitUntil(
        async () =>
          (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")) === providerId,
        { timeout: 15000, timeoutMsg: "未切回套餐 Provider" },
      );
      await browser.waitUntil(
        async () => !(await $('[data-testid="composer-provider-loading"]').isExisting()),
        { timeout: 15000, timeoutMsg: "连接 loading 未结束" },
      );
      expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).not.toBe("");
      expect(
        await $('[data-testid="composer-thought-slider"]').getAttribute("aria-valuetext"),
      ).not.toContain("—");
      expect(await $('[role="alert"]').isExisting()).toBe(false);
      const after = await readSettings();
      await writeFile(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `connection-effective-${target}.json`),
        JSON.stringify(
          {
            before: {
              providerFamilyDomain: before.providerFamilyDomain,
              providerFamilyDomainUpdatedAt: before.providerFamilyDomainUpdatedAt,
              selections: before.providerFamilyConnectionSelections,
            },
            after: {
              providerFamilyDomain: after.providerFamilyDomain,
              providerFamilyDomainUpdatedAt: after.providerFamilyDomainUpdatedAt,
              selections: after.providerFamilyConnectionSelections,
            },
          },
          null,
          2,
        ),
      );
      expect(after.providerFamilyDomain).toBe("bigmodel");
      expect(after.providerFamilyConnectionSelections).toEqual(
        before.providerFamilyConnectionSelections,
      );
      expect(after.providerFamilyDomainUpdatedAt).toBe(before.providerFamilyDomainUpdatedAt);
      await browser.keys("Escape");
    });
  }

  it("CTP-33: 另一窗口已切到其他团队时，Composer 选该团队按共享设置生效", async function () {
    // Root cause (CR-01): each window has its own Window Host, and settings written by another window do not refresh this window's account snapshot.
    // The fast path compares only the root/target two caches, and when both stay on the old team it is also judged effective, completing the model selection with the old team catalog without an error.
    this.timeout(120000);
    const teamProviderId = BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan;
    await prepareScenario("both", TEAM_PLAN_KEY, "twoTeams", "none", "en-US");
    await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
      includePlainModelFallback: false,
      providerId: teamProviderId,
      providerGroupKey: TEAM_PLAN_GROUP_KEY,
    });
    const teamA = await readProviderConnectionKey(teamProviderId);
    const written = await readSettings();
    // Simulate another window's Window Host: write only the shared settings file, and this window's Host receives no settings update event.
    const updatedAt = Number(written.providerFamilyDomainUpdatedAt ?? 0) + 1;
    await writeSettings({
      providerFamilyConnectionSelections: {
        bigmodel: {
          kind: "team-coding-plan",
          productId: "product-team-a",
          organizationId: "org-team-b",
          projectId: "proj-team-b",
        },
      },
      providerFamilyDomainUpdatedAt: updatedAt,
    });
    // Precondition: this window's root Host is still team A's identity, so the case covers "cache not resolved by the current settings".
    expect(await readProviderConnectionKey(teamProviderId)).toBe(teamA);
    const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
    await trigger.waitForClickable({ timeout: 30000 });
    await trigger.click();
    const connection = $('[data-testid="composer-provider-trigger"]');
    await connection.waitForClickable({ timeout: 15000 });
    expect(await connection.getText()).toContain("Team Org");
    await connection.click();
    const activeTeam = $('[aria-label="BigModel Active Team"]');
    await activeTeam.waitForClickable({ timeout: 15000 });
    await activeTeam.click();
    await browser.waitUntil(
      async () =>
        !(await $('[data-testid="composer-provider-loading"]').isExisting()) &&
        (await connection.getAttribute("aria-busy")) !== "true",
      { timeout: 30000, timeoutMsg: "连接 loading 未结束" },
    );
    const afterClick = await readProviderConnectionKey(teamProviderId);
    const teamB = await readProviderConnectionKey(teamProviderId, true);
    const after = await readSettings();
    const label = await connection.getText();
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "connection-other-window-team.json"),
      JSON.stringify(
        { teamA, afterClick, teamB, label, updatedAt: after.providerFamilyDomainUpdatedAt },
        null,
        2,
      ),
    );
    expect(teamB).not.toBe(teamA);
    expect(afterClick).toBe(teamB);
    expect(label).toContain("Active Team");
    expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-provider")).toBe(teamProviderId);
    expect(await $('[role="alert"]').isExisting()).toBe(false);
    // The shared settings are already team B; this window only needs to take effect by it, and need not write again.
    expect(after.providerFamilyConnectionSelections?.bigmodel).toMatchObject({
      organizationId: "org-team-b",
      projectId: "proj-team-b",
    });
    expect(after.providerFamilyDomainUpdatedAt).toBe(updatedAt);
    await browser.keys("Escape");
  });

  it("CTP-21: 调思考后解析未返回时选模型不能留下空档位", async function () {
    this.timeout(120000);
    await prepareScenario("both", PERSONAL_PLAN_KEY);
    const trigger = $(sel(TID_CHAT_MODEL_SELECT_TRIGGER));
    await trigger.waitForClickable({ timeout: 30000 });
    await trigger.click();
    await $('[data-testid="composer-thought-slider"]').waitForDisplayed();
    // Hold the next selection read of the real Renderer -> Host, deterministically covering the window of the user's consecutive operations.
    await browser.execute(() => {
      const element = document.querySelector('[data-testid="v4-model-config"]')!;
      let fiber = (element as any)[
        Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
      ];
      let service: any;
      while (fiber && !service) {
        service =
          fiber.memoizedProps?.value?.modelSelectionService ??
          fiber.memoizedProps?.services?.modelSelectionService;
        fiber = fiber.return;
      }
      if (!service) throw new Error("ModelSelectionService not found");
      const original = service.getView.bind(service);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      service.getView = async (...args: any[]) => {
        await pending;
        return original(...args);
      };
      Object.assign(window, {
        __releaseSelectionRead: () => {
          service.getView = original;
          release();
        },
      });
    });
    try {
      const slider = $('[data-testid="composer-thought-slider"]');
      await slider.click();
      await browser.keys("Home");
      expect(await $('[data-testid="composer-provider-loading"]').isExisting()).toBe(false);
      await writeFile(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, "reasoning-read-menu.json"),
        JSON.stringify(
          await browser.execute(() => ({
            config: (document.querySelector('[data-testid="v4-model-config"]') as HTMLElement)
              ?.dataset,
            menu: Array.from(document.querySelectorAll('[role="menu"]')).map((e) => e.textContent),
          })),
          null,
          2,
        ),
      );
      const flash = (await $$('[data-composer-model-list] [role="menuitemradio"]'))[1]!;
      await flash.click();
      await browser.waitUntil(
        async () =>
          (await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-model")) === "GLM-5.3-Flash",
      );
      expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).not.toBe("");
    } finally {
      await browser.execute(() => (window as any).__releaseSelectionRead());
    }
    await $('[data-testid="composer-thought-slider"]').waitForDisplayed();
    expect(await $(sel(TID_V4_MODEL_CONFIG)).getAttribute("data-thought")).not.toBe("");
    await browser.keys("Escape");
  });

  for (const locale of ["zh-CN", "en-US"] as const) {
    it(`CTP-02B: 侧栏头像菜单应显示当前已确认的 Team Plan 标签（${locale}）`, async function () {
      this.timeout(120000);

      await prepareScenario("teamOnly", TEAM_PLAN_KEY, "none", "none", locale);
      await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);

      const profileTrigger = $(sel(TID_LOGIN_TRIGGER));
      await profileTrigger.waitForDisplayed({
        timeout: 30000,
        timeoutMsg: "侧栏头像入口没有出现",
      });
      // The plan label in the English UI is Team; assert only the badge itself, to avoid a false pass when the username contains the team text.
      const teamLabel = locale === "zh-CN" ? "团队" : "Team";
      // The plan label has moved into the avatar menu; no longer look it up from the old layout of the avatar button.
      await profileTrigger.click();
      // The sidebar hint has moved to a delayed Tooltip and no longer keeps the native title; limit to the plan container to read visible text.
      const badge = $('[data-testid="profile-menu-plan"]');
      await badge.waitForDisplayed({ timeout: 30000 });
      await expect(badge).toHaveText(teamLabel);
      await browser.keys("Escape");
    });
  }

  it("CTP-03: 用户头像菜单应进入 Team Plan 使用统计并请求团队额度", async function () {
    this.timeout(120000);

    await prepareScenario("teamOnly", TEAM_PLAN_KEY);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);
    await openSidebarUsageStats();

    await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
    await clickUsageCodingPlanTab(TEAM_PLAN_KEY);
    await assertBodyTextIncludes(["Team Org", "90%"]);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/usage/quota/limit") &&
        request.query.type === "2" &&
        request.headers["bigmodel-organization"] === "org-team-a" &&
        request.headers["bigmodel-project"] === "proj-team-a",
      "头像菜单未按 Team Plan 请求 quota/limit?type=2",
    );
  });

  it("CTP-CN-03: 中国区主登录通过关联身份查询团队权益", async function () {
    this.timeout(120000);
    await prepareScenario("teamOnly", TEAM_PLAN_KEY, "none", "none", undefined, false, true);
    await openUsageCodingPlanTab(TEAM_PLAN_KEY);
    await assertBodyTextIncludes(["Team Org", "90%"]);
    await waitForMockRequest(
      (request) =>
        request.headers["bigmodel-organization"] === "org-team-a" &&
        request.headers["bigmodel-project"] === "proj-team-a" &&
        (request.headers.authorization === "e2e-bigmodel-oauth-token" ||
          request.headers.authorization === "Bearer e2e-bigmodel-oauth-token"),
      "关联团队没有使用 BigModel 业务身份",
    );
  });

  it("CTP-04: 使用统计编程套餐应显示 Team Plan 额度、模型用量和工具用量", async function () {
    this.timeout(120000);

    await prepareScenario("teamOnly", TEAM_PLAN_KEY);
    await openUsageCodingPlanTab(TEAM_PLAN_KEY);

    await assertBodyTextIncludes(["Team Org", "90%", "glm-credit-e2e"]);
    await assertBodyTextIncludesAny(["Models", "模型"]);
    await clickVisibleButtonByText(["Tools", "工具"]);
    await assertBodyTextIncludes(["E2E Search MCP"]);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/usage-detail") &&
        request.query.usageType === "MODEL" &&
        request.headers["bigmodel-organization"] === "org-team-a" &&
        request.headers["bigmodel-project"] === "proj-team-a",
      "使用统计未按 Team Plan 请求 MODEL credit detail",
    );
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/usage-detail") &&
        request.query.usageType === "MCP" &&
        request.headers["bigmodel-organization"] === "org-team-a" &&
        request.headers["bigmodel-project"] === "proj-team-a",
      "使用统计未按 Team Plan 请求 MCP credit detail",
    );
  });

  it("CTP-04B: 个人套餐应展示 credit activity、明细与性能数据", async function () {
    this.timeout(120000);

    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY);
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);

    await assertBodyTextIncludes(["glm-credit-e2e"]);
    await assertBodyTextIncludesAny(["Credits total", "积分总数"]);
    await clickVisibleButtonByText(["Tools", "工具"]);
    await assertBodyTextIncludes(["E2E Search MCP"]);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/activity") &&
        request.query.type === "1" &&
        !request.headers["bigmodel-organization"] &&
        !request.headers["bigmodel-project"],
      "个人套餐没有请求隔离的 credit activity",
    );
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/usage-detail") &&
        request.query.usageType === "MODEL",
      "个人套餐没有请求 MODEL credit detail",
    );
    await waitForMockRequest(
      (request) => request.path.endsWith("/api/monitor/usage/model-performance-day"),
      "个人套餐没有请求 model performance",
    );
  });

  for (const locale of ["zh-CN", "en-US"] as const) {
    it(`CTP-05: 切换连接后可分别查看个人与团队用量来源（${locale}）`, async function () {
      this.timeout(180000);

      await prepareScenario("both", TEAM_PLAN_KEY, "none", "none", locale);
      await openModelProviderSettings();
      await clickVisibleTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, BIGMODEL_ACCOUNT_NAV_KEY), {
        timeout: 30000,
        timeoutMsg: "BigModel 供应商导航项没有出现",
      });
      await selectConnectionModeOptionByTestId(
        testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, PERSONAL_PLAN_CONNECTION_KEY),
        "个人 Coding Plan",
      );
      await waitForBigModelConnectionSelection("individual-coding-plan");
      await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
      await assertBodyTextIncludes(["70%", "glm-credit-e2e"]);
      // The personal tab of usage stats is Individual Plan, not the Coding Plan on the left of the settings page.
      const personalTab = $(sel(testId(TID_SETTINGS_USAGE_TAB, `codingPlan:${PERSONAL_PLAN_KEY}`)));
      await expect(personalTab).toHaveText(locale === "zh-CN" ? "个人套餐" : "Individual Plan");
      await expect(personalTab).toHaveAttribute("aria-pressed", "true");
      // Usage stats show all sources by account; the team tab's name does not mean the personal panel leaks team quota.
      const teamTab = $(sel(testId(TID_SETTINGS_USAGE_TAB, `codingPlan:${TEAM_PLAN_KEY}`)));
      // Personal quota returns first, and the team source is added asynchronously afterward; wait for the target source to render, then verify the unselected state.
      await teamTab.waitForDisplayed({ timeout: 30_000 });
      await expect(teamTab).toHaveText("Team Org");
      await expect(teamTab).toHaveAttribute("aria-pressed", "false");

      await openModelProviderSettings();
      await clickVisibleTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, BIGMODEL_ACCOUNT_NAV_KEY), {
        timeout: 30000,
        timeoutMsg: "BigModel 供应商导航项没有出现",
      });
      await selectConnectionModeOptionByTestId(
        testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, TEAM_PLAN_KEY),
        "Team Org",
      );
      await waitForBigModelConnectionSelection("team-coding-plan");
      await openUsageCodingPlanTab(TEAM_PLAN_KEY);
      await assertBodyTextIncludes(["Team Org", "90%", "glm-credit-e2e"]);
    });
  }

  it("CTP-06: 启动恢复 OAuth 时应保留已选择的 Team Plan", async function () {
    this.timeout(120000);

    await prepareScenario("both", TEAM_PLAN_KEY);
    await waitForMockRequest(
      (request) => request.path.endsWith("/subscription/enterprise/v2/pricing"),
      "启动恢复 OAuth 时未请求企业套餐 pricing",
    );
    await browser.waitUntil(
      async () => {
        const selection = (await readSettings()).providerFamilyConnectionSelections?.bigmodel;
        return (
          selection?.kind === "team-coding-plan" &&
          selection.productId === "product-team-a" &&
          selection.organizationId === "org-team-a" &&
          selection.projectId === "proj-team-a"
        );
      },
      {
        timeout: 15000,
        timeoutMsg: "启动恢复 OAuth 后结构化 Team Plan selection 被覆盖",
      },
    );

    await openUsageCodingPlanTab(TEAM_PLAN_KEY);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/usage/quota/limit") &&
        request.query.type === "2" &&
        request.headers["bigmodel-organization"] === "org-team-a" &&
        request.headers["bigmodel-project"] === "proj-team-a",
      "启动恢复 OAuth 后使用统计未继续按 Team Plan 请求 quota/limit?type=2",
    );
  });

  it("CTP-07: 切换 7d/30d 应重新请求不同日期窗口且保持当前来源", async function () {
    this.timeout(120000);

    await prepareScenario("both", TEAM_PLAN_KEY);
    await openUsageCodingPlanTab(TEAM_PLAN_KEY);
    await clickVisibleButtonByText(["30 days", "近 30 日"]);
    const thirtyDayRequest = await waitForLatestMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/usage-detail") &&
        request.query.usageType === "MODEL" &&
        request.query.type === "3" &&
        requestRangeDays(request) === 29,
      "切换 30d 后没有请求新的日期窗口",
    );

    expect(thirtyDayRequest.headers["bigmodel-organization"]).toBe("org-team-a");
    expect(thirtyDayRequest.headers["bigmodel-project"]).toBe("proj-team-a");
    expect(
      daysBetweenMonitorTimes(
        requireQueryValue(thirtyDayRequest, "startTime"),
        requireQueryValue(thirtyDayRequest, "endTime"),
      ),
    ).toBe(29);

    await clickVisibleButtonByText(["7 days", "近 7 日"]);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/credit-usage/usage-detail") &&
        request.query.usageType === "MODEL" &&
        request.query.type === "3" &&
        requestRangeDays(request) === 6,
      "切回 7d 后没有恢复对应日期窗口",
    );
  });

  it("CTP-08: 窄窗口下 Usage tabs、range 与热力图仍可操作", async function () {
    this.timeout(120000);
    await setRendererViewport(430, 760);
    try {
      // This Case verifies only narrow-window interaction, and does not additionally bind the product rule of "which plan startup recovery
      // selects automatically when personal + Team both exist"; a single personal entitlement is used to keep the fixture's responsibility clear.
      await prepareScenario("personalOnly", PERSONAL_PLAN_KEY);
      await setSettingsTheme("zai-dark");
      await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
      await clickVisibleButtonByText(["30 days", "近 30 日"]);
      await assertBodyTextIncludes(["glm-credit-e2e"]);
      await assertBodyTextIncludesAny(["Token activity", "Token 活动"]);
    } finally {
      await setSettingsTheme("zai-light");
      await clearRendererViewport();
    }
  });

  it("CTP-09: activity 可选接口失败不拖垮 quota，刷新后恢复", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "optionalActivity");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);

    await assertBodyTextIncludes(["70%", "glm-credit-e2e"]);
    await assertBodyTextExcludes(["350.7K", "35.1万", "35.1 万"]);
    await setMockScenario("personalOnly", "none");
    await clickVisibleButtonByText(["Refresh", "刷新"]);
    await assertBodyTextIncludesAny(["350.7K", "35.1万", "35.1 万"]);
    await waitForMockRequest(
      (request) => request.path.endsWith("/api/monitor/credit-usage/activity"),
      "activity 恢复后刷新没有重新请求",
    );
  });

  it("CTP-10: Context hover 应按 access freshness 展示同一额度快照", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY);
    await selectBigModelCodingPlanRuntime("individual-coding-plan");
    const trigger = await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER));
    await trigger.waitForDisplayed({
      timeout: 15000,
      timeoutMsg: "Context usage trigger 没有出现",
    });
    await trigger.moveTo();
    await assertBodyTextIncludes(["70%"]);
    await assertBodyTextIncludesAny(["5 hours", "5 小时"]);
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/monitor/usage/quota/limit") && request.query.type !== "2",
      "Context access 没有读取个人套餐 quota",
    );
  });

  for (const [scenario, planKey, width] of [
    ["personalOnly", PERSONAL_PLAN_KEY, 1200],
    ["teamOnly", TEAM_PLAN_KEY, 1200],
    ["personalOnly", PERSONAL_PLAN_KEY, 390],
    ["teamOnly", TEAM_PLAN_KEY, 390],
  ] as const) {
    it(`CTP-11: ${scenario} ${width}px quota 失败保留套餐入口，重新进入来源后恢复`, async function () {
      this.timeout(120000);
      await prepareScenario(scenario, planKey, "quotaBusinessFailure");
      await openUsageSection();
      await setRendererViewport(width, 900);
      // The subscription query stays successful, a quota business failure cannot revoke the entitlement, and the confirm tab does not disappear;
      // load details then switch with a transport failure, covering the fatal text and subsequent recovery.
      await setMockScenario(scenario, "quotaFailure");
      await clickUsageCodingPlanTab(planKey);
      await assertBodyTextIncludesAny([
        "Unable to load usage stats",
        "无法读取用量统计。请稍后重试，或检查网络和供应商配置。",
      ]);
      await assertBodyTextExcludes(["350.7K", "35.1万", "35.1 万", "glm-credit-e2e"]);

      await setMockScenario(scenario, "none");
      await clickVisibleTestIdByDom(testId(TID_SETTINGS_USAGE_TAB, "app"), {
        timeout: 10000,
        timeoutMsg: "致命失败恢复时无法切换到 App Usage",
      });
      await clickUsageCodingPlanTab(planKey);
      await assertBodyTextIncludes([scenario === "teamOnly" ? "90%" : "70%", "glm-credit-e2e"]);
      await assertBodyTextIncludesAny(["350.7K", "35.1万", "35.1 万"]);
    });
  }

  it("QR-E2E-01: 空状态应调用 opportunity 并以强制 status 结果展示机会", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "emptyThenGrant");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);

    await waitForMockRequest(
      (request) => request.path.endsWith("/api/v1/coding-plan/reset/opportunity"),
      "空 reset 状态没有触发 opportunity",
    );
    await waitForResetOpportunityCount(1);

    const resetPaths = (await readMockRequests())
      .map((request) => request.path)
      .filter((path) => path.includes("/api/v1/coding-plan/reset/"));
    const opportunityIndex = resetPaths.findIndex((path) => path.endsWith("/opportunity"));
    expect(opportunityIndex).toBeGreaterThan(0);
    expect(resetPaths.slice(opportunityIndex + 1).some((path) => path.endsWith("/status"))).toBe(
      true,
    );

    // QR-E2E-05: the single-chance badge is likewise clickable and opens the reset dialog (a single chance shows no count pill, only the interaction is upgraded to a button).
    await clickResetOpportunityBadge();
    await assertBodyTextIncludesAny(["可重置额度", "Resettable quota"]);
    await assertBodyTextIncludesAny(["5 小时额度重置", "5-hour quota reset"]);
  });

  it("QR-E2E-02: 已有多类型机会时仍调用 opportunity，Dialog 只展示 status 权威数量", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "existingMultiple");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);

    await waitForMockRequest(
      (request) => request.path.endsWith("/api/v1/coding-plan/reset/opportunity"),
      "已有 reset 机会时没有继续触发 scope opportunity",
    );
    await waitForResetOpportunityCount(3);
    await clickResetOpportunityBadge();
    await assertBodyTextIncludesAny(["可重置额度", "Resettable quota"]);
    await assertBodyTextIncludesAny(["5 小时额度重置", "5-hour quota reset"]);
    await assertBodyTextIncludesAny(["周额度重置", "Weekly quota reset"]);
    // The count is no longer summarized into the title; FIVE_HOUR holds 2 chances, and is now shown by the count pill of that row.
    await assertBodyTextIncludesAny(["2 次", "×2"]);
  });

  it("QR-E2E-09: Composer 应常驻展示首次机会提醒并在 hover 后收起", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "existingMultiple");
    await reloadRendererWithBigModelCodingPlanSelection();

    await waitForContextResetReminder("initial", ["3 次重置额度", "3 reset available"]);
    await assertContextReminderHiddenInSettings("initial");
    const trigger = await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER));
    await trigger.moveTo();
    await browser.waitUntil(async () => !(await isContextResetReminderVisible("initial")), {
      timeout: 10000,
      timeoutMsg: "打开 Context 后首次 reset opportunity 提醒仍未收起",
    });
  });

  it("QR-E2E-10: 最早机会进入最后三分钟时应常驻展示临期提醒", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "urgentOpportunity");
    await reloadRendererWithBigModelCodingPlanSelection();

    await waitForContextResetReminder("urgent", ["重置额度过期", "Reset expires in"]);
    await assertContextReminderHiddenInSettings("urgent");
    const alarmAnimation = await browser.execute(() => {
      const icon = document.querySelector<HTMLElement>(
        '[data-context-reset-reminder="urgent"] .animate-zcode-alarm-ring',
      );
      return icon ? window.getComputedStyle(icon).animationName : null;
    });
    expect(alarmAnimation).toBe("zcode-alarm-ring");
  });

  it("QR-E2E-04: Composer Dialog 打开期间应保持 HoverCard 生命周期", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "existingMultiple");
    await selectBigModelCodingPlanRuntime("individual-coding-plan");

    const trigger = await $(sel(TID_CHAT_CONTEXT_USAGE_TRIGGER));
    await trigger.waitForDisplayed({
      timeout: 15000,
      timeoutMsg: "Context usage trigger 没有出现",
    });
    await trigger.moveTo();
    await waitForResetOpportunityCount(3, '[data-slot="hover-card-content"]');
    await clickResetOpportunityBadge('[data-slot="hover-card-content"]');

    await browser.waitUntil(
      async () => {
        const state = await readQuotaResetOverlayState();
        return state.dialogVisible && state.hoverCardVisible;
      },
      {
        timeout: 10000,
        timeoutMsg: "重置 Dialog 打开后 Composer HoverCard 被提前卸载",
      },
    );

    await browser.keys("Escape");
    await browser.waitUntil(
      async () => {
        const state = await readQuotaResetOverlayState();
        return !state.dialogVisible && !state.hoverCardVisible;
      },
      {
        timeout: 10000,
        timeoutMsg: "关闭重置 Dialog 后 Composer HoverCard 没有一起收起",
      },
    );
  });

  it("QR-E2E-03: FIVE_HOUR use 必须等待 status used_at 后才完成", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "fiveHourUse");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
    await waitForResetOpportunityCount(2);
    await clickResetOpportunityBadge();

    let resetButton: WebdriverIO.Element | undefined;
    // The five-hour button in the first frame of the entrance animation is still not visible; wait for the actual visibility condition, and do not judge a missing feature from one sample.
    await browser.waitUntil(
      async () => {
        resetButton = await findVisibleButtonByAriaLabels(
          ["重置 5 小时额度", "Reset 5-hour quota"],
          false,
          '[role="dialog"]',
        );
        return Boolean(resetButton);
      },
      { timeout: 10_000, timeoutMsg: "没有找到 FIVE_HOUR reset 按钮" },
    );
    if (!resetButton) throw new Error("没有找到 FIVE_HOUR reset 按钮");
    // Redemption cannot be undone: the first click only enters the confirm state, after cancel /use must not be sent, and only after confirm is it redeemed.
    await resetButton.click();
    // The confirm page has a fade-in animation, and right after switching the button opacity≈0 and isDisplayed judges it not visible; wait for the animation to end, then look for "Cancel".
    await browser.pause(500);
    const cancelButton = await findVisibleButtonByAriaLabels(
      ["取消", "Cancel"],
      true,
      '[role="dialog"]',
    );
    expect(await readFiveHourUseRequests()).toHaveLength(0);
    await cancelButton!.click();
    await browser.pause(500);
    expect(await readFiveHourUseRequests()).toHaveLength(0);
    await clickDialogFiveHourReset("取消确认后没有恢复 FIVE_HOUR reset 按钮");
    await waitForMockRequest(
      (request) =>
        request.path.endsWith("/api/v1/coding-plan/reset/use") &&
        isRecord(request.body) &&
        request.body.reset_type === "FIVE_HOUR",
      "五小时重置没有发送 reset_type=FIVE_HOUR",
    );
    // Dual JWT contract: Authorization carries the Bearer spark JWT, and X-Bigmodel-Authorization passes the MaaS JWT through directly.
    const useRequest = (await readMockRequests()).find((request) =>
      request.path.endsWith("/api/v1/coding-plan/reset/use"),
    );
    expect(useRequest?.headers.authorization).toBe("Bearer e2e-zcode-jwt");
    expect(useRequest?.headers["x-bigmodel-authorization"]).toBe("e2e-bigmodel-oauth-token");
    // Timing constraint: the status confirmation retry window after the client's use is only about 2.5 seconds, and every check before confirm
    // must be a single execute round trip, and must not send WebDriver commands button by button, otherwise on a slow machine the client's
    // failure branch would trigger first, and the success state would never appear after confirm.
    const processingState = await readDialogResetState();
    if (processingState.resetDisabled !== true || processingState.successVisible) {
      throw new Error(
        `status used_at 未确认前没有保持 processing: ${JSON.stringify(processingState)}`,
      );
    }

    await confirmResetUse();
    await browser.waitUntil(async () => (await readDialogResetState()).successVisible, {
      interval: 100,
      timeout: 10000,
      timeoutMsg: "status used_at 更新后没有显示成功状态",
    });
    await waitForMockRequest(
      (request) => request.path.endsWith("/api/v1/coding-plan/reset/history/read"),
      "确认 reset used_at 后没有上报 history/read",
    );
  });

  it("QR-E2E-14: 同类型多张机会核销一张后，弹框不重开即可展示并核销余下机会", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "multiFiveHourUse");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
    await waitForResetOpportunityCount(3);
    await clickResetOpportunityBadge();
    await assertBodyTextIncludesAny(["2 次", "×2"]);

    await clickDialogFiveHourReset("没有找到 FIVE_HOUR reset 按钮");
    await browser.waitUntil(async () => (await readFiveHourUseRequests()).length === 1, {
      timeout: 10000,
      timeoutMsg: "第一次五小时重置没有发送 /use",
    });

    // Regression point: after the success feedback ends the row stays in the dialog, directly shows the real countdown of the remaining 1 chance and becomes clickable again;
    // the old implementation showed "expires in 0 min 0 sec" here, and a second click was silently ignored, so one could only close and reopen the dialog.
    await waitForDialogResetState(
      (state) =>
        state.resetDisabled === false &&
        !state.successVisible &&
        state.weekResetVisible &&
        state.resetRowText !== null &&
        !["2 次", "×2", "0 分 0 秒", "0m 0s"].some((text) => state.resetRowText?.includes(text)),
      "核销一张后余下机会没有在弹框内直接恢复为可核销",
    );

    await clickDialogFiveHourReset("核销一张后没有找到余下机会的 FIVE_HOUR reset 按钮");
    await browser.waitUntil(async () => (await readFiveHourUseRequests()).length === 2, {
      timeout: 10000,
      timeoutMsg: "余下机会的再次点击没有真实发送 /use",
    });
    const idempotencyKeys = (await readFiveHourUseRequests()).map((request) =>
      isRecord(request.body) ? request.body.idempotency_key : undefined,
    );
    expect(new Set(idempotencyKeys).size).toBe(2);

    // After the chances are exhausted the five-hour row collapses, the weekly quota row is unaffected, and is not wrongly redeemed.
    await waitForDialogResetState(
      (state) => state.resetDisabled === null && !state.successVisible && state.weekResetVisible,
      "五小时机会耗尽后该行没有收起",
    );
    expect(
      (await readMockRequests()).some(
        (request) =>
          request.path.endsWith("/api/v1/coding-plan/reset/use") &&
          isRecord(request.body) &&
          request.body.reset_type === "WEEK",
      ),
    ).toBe(false);
  });

  it("QR-E2E-15: 完成态再次核销时 status 仍是上一张 used_at，读到新 used_at 才确认成功", async function () {
    this.timeout(120000);
    // The mock makes the /use result visible on /status only after a 600ms delay, and within the window /status still returns the previous one's used_at.
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "multiFiveHourUseLagging");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
    await waitForResetOpportunityCount(3);
    await clickResetOpportunityBadge();
    await assertBodyTextIncludesAny(["2 次", "×2"]);

    await clickDialogFiveHourReset("没有找到 FIVE_HOUR reset 按钮");
    await browser.waitUntil(async () => (await readFiveHourUseRequests()).length === 1, {
      timeout: 10000,
      timeoutMsg: "第一次五小时重置没有发送 /use",
    });
    await waitForDialogResetState(
      (state) => state.resetDisabled === false && !state.successVisible && state.weekResetVisible,
      "第一次核销后余下机会没有恢复为可核销",
    );

    await clickDialogFiveHourReset("核销一张后没有找到余下机会的 FIVE_HOUR reset 按钮");
    await browser.waitUntil(async () => (await readFiveHourUseRequests()).length === 2, {
      timeout: 10000,
      timeoutMsg: "余下机会的再次点击没有真实发送 /use",
    });

    // Regression point: the old implementation took the previous one's used_at in the lagging snapshot as the second success, and after playing the success feedback early the row
    // went back to "1 left, clickable", and collapsed only at the next 60s poll. After the fix it stays in processing, and completes only on reading a new used_at.
    let revertedToClickable = false;
    await waitForDialogResetState((state) => {
      revertedToClickable ||= state.resetDisabled === false;
      return state.resetDisabled === null && !state.successVisible && state.weekResetVisible;
    }, "完成态再次核销后五小时行没有随机会耗尽收起");
    expect(revertedToClickable).toBe(false);
    expect(await readFiveHourUseRequests()).toHaveLength(2);
  });

  it("QR-E2E-16: 确认中的周机会失效后又出现，弹框保持列表，需重新点重置并重走防连点", async function () {
    this.timeout(120000);
    await prepareScenario("personalOnly", PERSONAL_PLAN_KEY, "none", "weekToggle");
    await openUsageCodingPlanTab(PERSONAL_PLAN_KEY);
    await waitForResetOpportunityCount(2);
    await clickResetOpportunityBadge();

    const weekResetButton = await findVisibleButtonByAriaLabels(
      ["重置周额度", "Reset weekly quota"],
      true,
      '[role="dialog"]',
    );
    await weekResetButton!.click();
    await waitForDialogResetState(
      (state) => state.weekConfirmVisible,
      "点击周额度重置后没有进入确认页",
    );

    // The weekly chance is redeemed elsewhere: /status no longer returns WEEK, and FIVE_HOUR keeps the dialog mounted.
    await setResetWeekAvailable(false);
    await triggerResetStatusRefresh();
    await waitForDialogResetState(
      (state) =>
        !state.weekConfirmVisible && !state.weekResetVisible && state.resetDisabled === false,
      "周机会失效后确认页没有退回列表",
    );

    // The weekly chance is issued again: the regression point is that the dialog stays on the list, and does not automatically jump back to the old confirm page.
    await setResetWeekAvailable(true);
    await triggerResetStatusRefresh();
    await waitForDialogResetState(
      (state) => state.weekResetVisible && state.resetDisabled === false,
      "周机会恢复后列表没有重新展示周额度行",
    );
    await browser.pause(600);
    expect((await readDialogResetState()).weekConfirmVisible).toBe(false);
    expect(await readWeekUseRequests()).toHaveLength(0);

    // Only clicking the in-row "Reset" again enters the confirm page; a confirm click right after within the same event loop falls inside the 500ms anti-double-click window,
    // and must be ignored. A single execute completes both clicks, so the WebDriver round-trip time does not cross the window.
    const guardedClick = await browser.execute(
      async (resetLabels: string[], confirmLabels: string[]) => {
        const find = (labels: string[]) =>
          Array.from(
            document
              .querySelector('[role="dialog"]')
              ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
          ).find((button) => labels.includes(button.getAttribute("aria-label") ?? ""));
        const startedAt = performance.now();
        find(resetLabels)?.click();
        // Poll by real elapsed time waiting for React to commit the confirm page; click only within 300ms of entering the confirm page, leaving 500ms of anti-double-click margin.
        // When rendering is blocked beyond the safe window, do not click, and leave it to the outer assertion to fail clearly with the elapsed time, avoiding a wrong /use.
        let confirm = find(confirmLabels);
        while (!confirm && performance.now() - startedAt < 300) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          confirm = find(confirmLabels);
        }
        const elapsedMs = Math.round(performance.now() - startedAt);
        if (!confirm || elapsedMs >= 300)
          return { clicked: false, found: Boolean(confirm), elapsedMs };
        confirm.click();
        return { clicked: true, found: true, elapsedMs };
      },
      ["重置周额度", "Reset weekly quota"],
      ["确认重置周额度", "Confirm weekly quota reset"],
    );
    if (!guardedClick.clicked) {
      throw new Error(`防连点窗口内未能点到确认按钮：${JSON.stringify(guardedClick)}`);
    }
    await browser.pause(300);
    expect(await readWeekUseRequests()).toHaveLength(0);

    await browser.pause(400);
    const weekConfirmButton = await findVisibleButtonByAriaLabels(
      ["确认重置周额度", "Confirm weekly quota reset"],
      true,
      '[role="dialog"]',
    );
    await weekConfirmButton!.click();
    await browser.waitUntil(async () => (await readWeekUseRequests()).length === 1, {
      timeout: 10000,
      timeoutMsg: "防连点窗口过后确认没有发送 WEEK /use",
    });
    expect(await readFiveHourUseRequests()).toHaveLength(0);
  });
});

async function prepareScenario(
  scenario: CodingPlanScenario,
  bigmodelSelectedKey: string,
  faultMode: CodingPlanFaultMode = "none",
  resetScenario: CodingPlanResetScenario = "none",
  locale?: "zh-CN" | "en-US",
  loggedOut = false,
  linkedChinaLogin = false,
) {
  // Reason for the fix: the same spec switches personal/team plan scenarios consecutively. The entitlement cache of the file:// origin must be cleaned
  // before the old Electron exits; running browser.execute after exit gets swallowed by an exception,
  // and the previous scenario's Team snapshot would pollute the next scenario.
  await clearUsageEntitlementCache();
  // Bug root cause: when the old Electron/host is still alive and setting.json is changed directly, the async write-back in the exit stage
  // would overwrite the next scenario's fixture with the previous scenario's. First wait for the process to exit completely, then write the persisted fixture, and finally
  // let reloadSession only create the new app, so the scenario boundary is deterministic.
  await quitElectronAppGracefully();
  await setMockScenario(scenario, faultMode);
  await setResetMockScenario(resetScenario);
  await writeCredentials({
    "oauth:active_provider": "bigmodel",
    "oauth:bigmodel:access_token": "e2e-bigmodel-oauth-token",
    "oauth:bigmodel:user_info": JSON.stringify({
      displayName: "BigModel E2E",
      id: "bigmodel-e2e-user",
      username: "bigmodel-e2e-user",
    }),
    zcodejwttoken:
      resetScenario === "none" &&
      !faultMode.startsWith("startBalance") &&
      faultMode !== "expiredTeam"
        ? ""
        : "e2e-zcode-jwt",
  });
  if (linkedChinaLogin)
    await writeCredentials({
      "oauth:active_provider": "zai_cn",
      "oauth:session_revision": "e2e-cn-team-revision",
      "oauth:bigmodel:access_token": "",
      "oauth:bigmodel:user_info": "",
      "oauth:zai_cn:access_token": "e2e-cn-upstream-token",
      "oauth:zai_cn:user_info": JSON.stringify({
        user_id: "e2e-cn-team-user",
        name: "CN Team User",
      }),
      "oauth:linked_bigmodel": JSON.stringify({
        userId: "e2e-cn-team-user",
        customerId: "bigmodel-e2e-user",
        accessToken: "e2e-bigmodel-oauth-token",
      }),
      zcodejwttoken: "e2e-cn-team-zcode-jwt",
    });
  if (loggedOut)
    await writeCredentials({
      "oauth:active_provider": "",
      "oauth:bigmodel:access_token": "",
      "oauth:bigmodel:user_info": "",
      "oauth:zai:access_token": "",
      "oauth:zai:user_info": "",
      zcodejwttoken: "",
    });
  const connectionSelection = parseBigModelConnectionSelection(bigmodelSelectedKey);
  await writeSettings({
    ...(locale ? { locale, localePreference: locale } : {}),
    providerFamilyConnectionSelections: {
      bigmodel: connectionSelection,
    },
    providerFamilyDomain: "bigmodel",
    providerFamilyDomainMigrated: true,
    // Bug root cause: multiple reloadSession calls in the same spec inherit the workspace written back when the previous scenario closed.
    // The model-resolution seed of the Team Plan case explicitly writes DEFAULT_WORKSPACE, so the startup entry also
    // must be pinned to the same project workspace, and must not occasionally land in the conversation workspace.
    lastWorkspaceSession: [
      {
        kind: "local",
        workspacePath: DEFAULT_WORKSPACE,
        workspacePurpose: "project",
      },
    ],
    lastActiveTabIndex: 0,
  });
  // Reason for the fix: browser.refresh() directly on the file:// renderer of Electron E2E
  // occasionally lands on chrome-error://chromewebdata, and later waits would slow every case by 30s.
  // Scenario switching needs main/host to re-read the disk settings, so reloadSession is used to rebuild the app.
  await browser.reloadSession();
  // Escape only temporarily closes the career onboarding; reloading the Renderer would cover the Composer again.
  // Reuse the real Skip flow to complete the onboarding of the isolated account, ensuring the preconditions of reload-type cases are persisted.
  await skipOccupationOnboardingIfPresent();
  await waitForDefaultWorkspaceReady(60000);
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);
  await closeTransientOverlays();
  await waitForProviderConfigPolling();
}

function parseBigModelConnectionSelection(selectedKey: string) {
  if (selectedKey === BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan)
    return { kind: "start-plan" as const };
  const parts = selectedKey.split(":");
  if (parts[0] !== "team") {
    return { kind: "individual-coding-plan" as const };
  }
  const [, family, productId, organizationId, projectId] = parts;
  if (family !== "bigmodel" || !productId || !organizationId || !projectId) {
    throw new Error(`无效 Team Plan key: ${selectedKey}`);
  }
  return {
    kind: "team-coding-plan" as const,
    productId,
    organizationId,
    projectId,
  };
}

async function waitForBigModelConnectionSelection(
  kind: "individual-coding-plan" | "team-coding-plan",
) {
  await browser.waitUntil(
    async () => (await readSettings()).providerFamilyConnectionSelections?.bigmodel?.kind === kind,
    {
      timeout: 15000,
      timeoutMsg: `BigModel 连接方式没有收敛到 ${kind}`,
    },
  );
  await waitForProviderConfigPolling();
}

async function clearUsageEntitlementCache() {
  // Reason for the fix: this spec switches personalOnly/teamOnly mocks within the same file:// origin.
  // The short-TTL localStorage cache of useUsageEntitlement keeps the previous scenario's no_plan,
  // causing the Coding Plan tab to be misjudged as nonexistent the next time the Usage page is opened.
  try {
    await browser.execute(() => {
      const prefix = "zcode:usage-entitlement:";
      for (const key of Object.keys(window.localStorage)) {
        if (key.startsWith(prefix)) {
          window.localStorage.removeItem(key);
        }
      }
    });
  } catch {
    // Occasionally no executable renderer exists around reloadSession; a cache cleanup failure does not block scenario rebuild.
  }
}

async function openModelProviderSettings() {
  await closeTransientOverlays();
  await ensureSettingsPageOpen();
  await clickVisibleTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), {
    timeout: 10000,
    timeoutMsg: "设置页没有出现模型供应商分区入口",
  });
}

async function assertConnectionModeOptionsInclude(
  expectedOptions: Array<{ key: string; labels: string[] }>,
) {
  await openConnectionModeSelect();
  try {
    for (const expectedOption of expectedOptions) {
      const optionTestId = testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, expectedOption.key);
      const option = await $(sel(optionTestId));
      await option.waitForDisplayed({
        timeout: 10000,
        timeoutMsg: `没有找到连接方式选项: ${optionTestId}`,
      });
      const optionText = await option.getText();
      expect(expectedOption.labels.some((label) => optionText.includes(label))).toBe(true);
    }
  } finally {
    await browser.keys("Escape");
  }
}

async function selectConnectionModeOptionByTestId(optionTestId: string, labelForError: string) {
  await openConnectionModeSelect();
  const option = await $(sel(optionTestId));
  await option.waitForDisplayed({
    timeout: 10000,
    timeoutMsg: `没有找到连接方式选项: ${labelForError}`,
  });
  await option.click();
}

async function openConnectionModeSelect() {
  await clickVisibleTestIdByDom(TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER, {
    timeout: 10000,
    timeoutMsg: "连接方式选择器没有出现",
  });
}

async function openUsageCodingPlanTab(sourceId?: string) {
  await openUsageSection();
  await clickUsageCodingPlanTab(sourceId);
  await assertBodyTextIncludesAny(["剩余额度", "Quota remaining", "Quota Remaining"]);
}

async function openUsageSection() {
  await closeTransientOverlays();
  await ensureSettingsPageOpen();
  await clickVisibleTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "usage"), {
    timeout: 10000,
    timeoutMsg: "设置页没有出现使用统计分区入口",
  });
}

async function ensureSettingsPageOpen() {
  const settingsPage = $(sel(TID_SETTINGS_PAGE));
  if (!(await settingsPage.isDisplayed().catch(() => false))) {
    // Bug root cause: the new settings architecture also keeps a hidden copy of the responsive navigation, and the old helper taking the first
    // test-id could click an invisible node and close the settings page, causing later false reports that the Coding Plan tab disappeared.
    await clickVisibleTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
      timeout: 10000,
      timeoutMsg: "没有找到设置入口按钮",
    });
    await settingsPage.waitForDisplayed({ timeout: 10000 });
  }
}

async function openSidebarUsageStats() {
  await closeTransientOverlays();
  await clickVisibleTestIdByDom(TID_LOGIN_TRIGGER, {
    timeout: 10000,
    timeoutMsg: "没有找到头像菜单入口",
  });
  await clickVisibleTestIdByDom(TID_SIDEBAR_CODING_PLAN_USAGE_BUTTON, {
    timeout: 10000,
    timeoutMsg: "没有找到头像菜单里的使用统计入口",
  });
}

async function closeTransientOverlays() {
  await browser.keys("Escape");
  await browser.pause(100);
}

async function clickUsageCodingPlanTab(sourceId?: string) {
  // Reason for the fix: the usage stats page changed from a single "codingPlan" tab to being generated per source as
  // "codingPlan:<sourceId>", and the test can no longer hard-code the old test id.
  const staticTabId = testId(TID_SETTINGS_USAGE_TAB, "codingPlan");
  const prefix = `${testId(TID_SETTINGS_USAGE_TAB, "codingPlan:")}`;
  const preferredTabId = sourceId ? testId(TID_SETTINGS_USAGE_TAB, `codingPlan:${sourceId}`) : null;
  let selectedTestId = "";
  try {
    await browser.waitUntil(
      async () => {
        selectedTestId = (await browser.execute(
          (legacyTestId, dynamicPrefix, targetTestId) => {
            const candidates = Array.from(
              document.querySelectorAll<HTMLElement>("[data-testid]"),
            ).filter((element) => {
              const current = element.dataset.testid ?? "";
              return current === legacyTestId || current.startsWith(dynamicPrefix);
            });
            // Reason for the fix: when sourceId is passed, what is verified is that plan identity. The old helper
            // silently clicked the first visible tab when the target was not found, disguising "personal plan missing" as
            // a later Team data assertion failure. When a target is specified it must hit exactly.
            const ordered = targetTestId
              ? candidates.filter((element) => element.dataset.testid === targetTestId)
              : candidates;
            const visible = ordered.find((element) => {
              const style = window.getComputedStyle(element);
              return !(
                style.display === "none" ||
                style.visibility === "hidden" ||
                Number(style.opacity) === 0 ||
                element.getClientRects().length === 0 ||
                element.closest('[aria-hidden="true"], [hidden]')
              );
            });
            return visible?.dataset.testid ?? "";
          },
          staticTabId,
          prefix,
          preferredTabId,
        )) as string;
        return Boolean(selectedTestId);
      },
      {
        timeout: 30000,
        timeoutMsg: "设置页没有出现使用统计 Coding Plan tab",
      },
    );
    const tab = await $(sel(selectedTestId));
    await tab.click();
  } catch (error) {
    throw new Error(
      `设置页没有出现或无法激活 Coding Plan tab: ${selectedTestId}\n${await collectCodingPlanUsageDiagnostics()}`,
      { cause: error },
    );
  }
}

async function setRendererViewport(width: number, height: number) {
  await sendRendererEmulationCommand("Emulation.setDeviceMetricsOverride", {
    deviceScaleFactor: 1,
    height,
    mobile: false,
    width,
  });
  await browser.waitUntil(
    async () => browser.execute((expectedWidth) => window.innerWidth === expectedWidth, width),
    { timeout: 10000, timeoutMsg: `renderer viewport 没有收敛到 ${width}px` },
  );
}

async function setSettingsTheme(theme: "zai-light" | "zai-dark") {
  const changed = await browser.execute((nextTheme) => {
    const actions = (window as typeof window & { __testActions?: Record<string, unknown> })
      .__testActions;
    const setTheme = actions?.setTheme;
    if (typeof setTheme !== "function") return false;
    (setTheme as (value: string) => void)(nextTheme);
    return true;
  }, theme);
  expect(changed).toBe(true);
}

async function clearRendererViewport() {
  await sendRendererEmulationCommand("Emulation.clearDeviceMetricsOverride");
}

async function sendRendererEmulationCommand(method: string, params: Record<string, unknown> = {}) {
  const sent = await browser.electron.execute(
    async (electron, command, commandParams) => {
      const window = electron.BrowserWindow.getAllWindows().find(
        (candidate) => !candidate.isDestroyed() && candidate.isVisible(),
      );
      if (!window) return false;
      const devtools = window.webContents.debugger;
      if (!devtools.isAttached()) devtools.attach("1.3");
      await devtools.sendCommand(command, commandParams);
      return true;
    },
    method,
    params,
  );
  expect(sent).toBe(true);
}

async function collectCodingPlanUsageDiagnostics() {
  const providers = (await readModelProviders()).map((provider) => ({
    id: provider.id,
    enabled: provider.enabled,
    hasApiKey: provider.apiKey.trim().length > 0,
    systemDisabledReason: provider.systemDisabledReason ?? null,
  }));
  const requests = (await readMockRequests()).map((request) => ({
    path: request.path,
    query: request.query,
    organization: request.headers["bigmodel-organization"] ?? null,
    project: request.headers["bigmodel-project"] ?? null,
  }));
  return `诊断: ${JSON.stringify(
    {
      bodyText: (await getBodyText()).slice(0, 2000),
      providers,
      requests,
    },
    null,
    2,
  )}`;
}

async function clickVisibleTestIdByDom(
  currentTestId: string,
  { timeout = 10000, timeoutMsg = `页面没有可见的 test id: ${currentTestId}` } = {},
) {
  // Reason for the fix: the avatar menu content uses forceMount, and hidden menu items also stay in the DOM.
  // Here one must wait for a really visible menu item before triggering, otherwise a hidden node would be clicked.
  let latestReason = "not-started";
  await browser.waitUntil(
    async () => {
      const result = (await browser.execute((targetTestId) => {
        function isVisible(element: HTMLElement) {
          const style = window.getComputedStyle(element);
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) === 0
          ) {
            return false;
          }
          if (element.getClientRects().length === 0) {
            return false;
          }
          return !element.closest('[aria-hidden="true"], [hidden]');
        }

        function dispatchE2EActivation(element: HTMLElement) {
          element.focus();
          const pointerEventCtor = window.PointerEvent ?? MouseEvent;
          for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
            const event =
              type.startsWith("pointer") && pointerEventCtor === window.PointerEvent
                ? new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    pointerId: 1,
                    pointerType: "mouse",
                    isPrimary: true,
                  })
                : new MouseEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    view: window,
                  });
            element.dispatchEvent(event);
          }
        }

        const element = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
          (item) => item.dataset.testid === targetTestId && isVisible(item),
        );
        if (!element) {
          return { clicked: false, reason: "missing-visible" };
        }
        const disabled =
          (element instanceof HTMLButtonElement ||
            element instanceof HTMLInputElement ||
            element instanceof HTMLSelectElement ||
            element instanceof HTMLTextAreaElement) &&
          element.disabled;
        if (disabled) {
          return { clicked: false, reason: "disabled" };
        }
        dispatchE2EActivation(element);
        return { clicked: true };
      }, currentTestId)) as { clicked: boolean; reason?: string };
      latestReason = result.reason ?? "clicked";
      return result.clicked;
    },
    {
      timeout,
      timeoutMsg: `${timeoutMsg}: ${latestReason}`,
    },
  );
}

async function selectBigModelCodingPlanRuntime(
  planKind: "individual-coding-plan" | "team-coding-plan" = "individual-coding-plan",
) {
  const providerId =
    planKind === "team-coding-plan"
      ? "account:bigmodel-team-coding-plan"
      : "account:bigmodel-individual-coding-plan";
  // Bug root cause: writing only selectedSupplierKey updates only the supplier navigation resolution state, and does not update
  // the Composer's Effective Model. Context usage decides the plan type by the real Effective Provider,
  // so the test must complete one Provider/Model selection like a user.
  await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
    includePlainModelFallback: false,
    providerId,
    providerName: "BigModel Coding Plan",
  });
}

async function reloadRendererWithBigModelCodingPlanSelection() {
  // Bug root cause: QR-09/10 verify the resident reminder at the first Renderer mount. Selecting via the model menu would
  // produce a pointerdown outside the reminder, which by product rules marks the just-appeared reminder as read; before the app exits the
  // seed would also be overwritten by the old Renderer's close write-back. Writing the official selection store directly and reloading only the Renderer,
  // both uses the real ModelSelection and introduces no test-only runtime entry or extra Host restart.
  await seedPersistedModelSelection({
    modelId: BIGMODEL_E2E_MODEL,
    providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    reasoningLevel: "max",
  });
  await browser.execute(() => window.location.reload());
  await waitForDefaultWorkspaceReady(60000);
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);
  await waitForProviderConfigPolling();

  // Bug root cause: writing the recent selection directly covers only the draft's persistence entry; if the current
  // ModelSelectionView does not yet include that Account Provider, the Composer falls back to
  // preferredSelection under the existing contract. First complete one valid selection through the real selection control, then reload once, and what is verified is
  // the selection -> opportunity chain users actually go through, not a test-only localStorage assumption.
  await selectRegistryProviderModelById(BIGMODEL_E2E_MODEL, {
    includePlainModelFallback: false,
    providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    providerName: "BigModel Coding Plan",
  });
  await browser.execute(() => window.location.reload());
  await waitForDefaultWorkspaceReady(60000);
  await waitForWorkspaceApp(DEFAULT_WORKSPACE, 60000);
  await waitForProviderConfigPolling();
}

async function setMockScenario(
  scenario: CodingPlanScenario,
  faultMode: CodingPlanFaultMode = "none",
) {
  const baseUrl = getMockBaseUrl();
  const response = await fetch(`${baseUrl}/__e2e/coding-plan/scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      faultMode,
      scenario,
      providerResponsive: faultMode.startsWith("startBalance"),
    }),
  });
  if (!response.ok) {
    throw new Error(`切换 Coding Plan mock scenario 失败: ${response.status}`);
  }
}

async function setResetMockScenario(resetScenario: CodingPlanResetScenario) {
  const response = await fetch(`${getMockBaseUrl()}/__e2e/coding-plan/reset-scenario`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resetScenario }),
  });
  if (!response.ok) {
    throw new Error(`切换 Coding Plan reset mock scenario 失败: ${response.status}`);
  }
}

async function setResetWeekAvailable(available: boolean) {
  const response = await fetch(`${getMockBaseUrl()}/__e2e/coding-plan/reset-week-available`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ available }),
  });
  if (!response.ok) {
    throw new Error(`切换 Coding Plan WEEK 机会失败: ${response.status}`);
  }
}

/** The reset polling interval is 5 minutes; one "hide → visible" makes the shared Coordinator re-pull /status immediately.
 *  First wait past the 1.5s freshness cache of /status, otherwise the refresh after becoming visible would reuse the old snapshot. */
async function triggerResetStatusRefresh() {
  await browser.pause(1600);
  await browser.execute(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    // Delete the override on the instance, and restore the real getter (visible) on the prototype.
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function confirmResetUse() {
  const response = await fetch(`${getMockBaseUrl()}/__e2e/coding-plan/reset-confirm-use`, {
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(`确认 Coding Plan reset use 失败: ${response.status}`);
  }
}

async function waitForResetOpportunityCount(count: number, rootSelector?: string) {
  await browser.waitUntil(
    async () => {
      const labels = (await browser.execute((root: string | undefined) => {
        const scope = root ? document.querySelector(root) : document;
        return Array.from(
          scope?.querySelectorAll<HTMLElement>('[data-reset-opportunity="true"]') ?? [],
        )
          .filter((element) => {
            const style = window.getComputedStyle(element);
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              element.getClientRects().length > 0
            );
          })
          .map((element) => element.innerText.trim());
      }, rootSelector)) as string[];
      return labels.some((label) => label.includes(String(count)));
    },
    {
      timeout: 10000,
      timeoutMsg: `没有展示 ${count} 次 reset opportunity`,
    },
  );
}

async function clickResetOpportunityBadge(rootSelector?: string) {
  const selector = rootSelector
    ? `${rootSelector} [data-reset-opportunity="true"]`
    : '[data-reset-opportunity="true"]';
  for (const badge of await $$(selector)) {
    if (await badge.isDisplayed()) {
      await badge.click();
      return;
    }
  }
  throw new Error("没有找到可点击的 reset opportunity 徽标");
}

async function isContextResetReminderVisible(phase: "initial" | "urgent") {
  return browser.execute((currentPhase) => {
    const element = document.querySelector<HTMLElement>(
      `[data-context-reset-reminder="${currentPhase}"]`,
    );
    if (!element) return false;
    const style = window.getComputedStyle(element);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      element.getClientRects().length > 0
    );
  }, phase);
}

async function waitForContextResetReminder(phase: "initial" | "urgent", expectedTexts: string[]) {
  try {
    await browser.waitUntil(
      async () => {
        if (!(await isContextResetReminderVisible(phase))) return false;
        const text = (await browser.execute((currentPhase) => {
          return (
            document.querySelector<HTMLElement>(`[data-context-reset-reminder="${currentPhase}"]`)
              ?.innerText ?? ""
          );
        }, phase)) as string;
        return expectedTexts.some((expected) => text.includes(expected));
      },
      {
        timeout: 15000,
        timeoutMsg: `没有展示 ${phase} reset opportunity reminder`,
      },
    );
  } catch (error) {
    // Bug investigation: a missing reminder must not leave only a waitUntil timeout. The opportunity interface, the Context trigger and
    // the actual DOM all go into the failure evidence, so as to tell "no data" from "an opportunity exists but the reminder was collapsed".
    const reminderDiagnostics = await browser.execute(
      (contextTriggerTestId) => ({
        bodyText: document.body?.innerText?.slice(-2500) ?? "",
        contextTriggerVisible: Array.from(
          document.querySelectorAll<HTMLElement>(`[data-testid="${contextTriggerTestId}"]`),
        ).some((element) => element.getClientRects().length > 0),
        opportunityBadges: Array.from(
          document.querySelectorAll<HTMLElement>('[data-reset-opportunity="true"]'),
        ).map((element) => ({
          text: element.innerText,
          visible: element.getClientRects().length > 0,
        })),
        reminders: Array.from(
          document.querySelectorAll<HTMLElement>("[data-context-reset-reminder]"),
        ).map((element) => ({
          phase: element.dataset.contextResetReminder ?? null,
          text: element.innerText,
          visible: element.getClientRects().length > 0,
        })),
      }),
      TID_CHAT_CONTEXT_USAGE_TRIGGER,
    );
    const resetRequests = (await readMockRequests())
      .filter((request) => request.path.includes("/coding-plan/reset/"))
      .map((request) => ({ method: request.method, path: request.path }));
    throw new Error(
      `没有展示 ${phase} reset opportunity reminder\n诊断: ${JSON.stringify(
        { reminderDiagnostics, resetRequests },
        null,
        2,
      )}`,
      { cause: error },
    );
  }
}

async function readQuotaResetOverlayState() {
  return browser.execute(() => {
    const isVisible = (element: Element | null) => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        element.getClientRects().length > 0
      );
    };
    return {
      dialogVisible: isVisible(document.querySelector('[role="dialog"]')),
      hoverCardVisible: isVisible(document.querySelector('[data-slot="hover-card-content"]')),
    };
  });
}

async function findVisibleButtonByAriaLabels(
  labels: string[],
  required = true,
  rootSelector?: string,
) {
  const selector = rootSelector ? `${rootSelector} button` : "button";
  for (const button of await $$(selector)) {
    if (!(await button.isDisplayed())) continue;
    const ariaLabel = await button.getAttribute("aria-label");
    if (ariaLabel && labels.includes(ariaLabel)) return button;
  }
  if (required) throw new Error(`找不到按钮: ${labels.join("/")}`);
  return undefined;
}

/** Read, in a single execute round trip, the FIVE_HOUR reset button and success state in the dialog; the confirm of QR-E2E-03
 *  window is only about 2.5 seconds, and the many WebDriver round trips of per-button isDisplayed/getAttribute would exceed it. */
async function readFiveHourUseRequests() {
  return (await readMockRequests()).filter(
    (request) =>
      request.path.endsWith("/api/v1/coding-plan/reset/use") &&
      isRecord(request.body) &&
      request.body.reset_type === "FIVE_HOUR",
  );
}

async function readWeekUseRequests() {
  return (await readMockRequests()).filter(
    (request) =>
      request.path.endsWith("/api/v1/coding-plan/reset/use") &&
      isRecord(request.body) &&
      request.body.reset_type === "WEEK",
  );
}

async function clickDialogFiveHourReset(missingMessage: string) {
  const button = await findVisibleButtonByAriaLabels(
    ["重置 5 小时额度", "Reset 5-hour quota"],
    false,
    '[role="dialog"]',
  );
  if (!button) throw new Error(missingMessage);
  await button.click();
  // Redemption in the dialog needs a second confirmation: the first click only expands the confirmation, and clicking "Confirm reset" again is what sends /use.
  // Within the 500ms right after the confirm state appears, confirm clicks are ignored (anti-double-click pass-through); here wait past that time and then click.
  await browser.pause(600);
  const confirmButton = await findVisibleButtonByAriaLabels(
    ["确认重置 5 小时额度", "Confirm 5-hour quota reset"],
    false,
    '[role="dialog"]',
  );
  if (!confirmButton) throw new Error(`${missingMessage}（缺少确认按钮）`);
  await confirmButton.click();
}

async function readDialogResetState() {
  return browser.execute(
    (
      resetLabels: string[],
      successLabels: string[],
      weekResetLabels: string[],
      weekConfirmLabels: string[],
    ) => {
      const dialog = document.querySelector('[role="dialog"]');
      const buttons = dialog
        ? Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"))
        : [];
      const findByLabels = (candidates: string[]) =>
        buttons.find((button) => candidates.includes(button.getAttribute("aria-label") ?? "")) ??
        null;
      const resetButton = findByLabels(resetLabels);
      return {
        resetDisabled: resetButton ? resetButton.disabled : null,
        // The reset button, the type name, the count pill and the countdown sit in the same row container, used to assert what that row shows.
        resetRowText: resetButton?.parentElement?.innerText ?? null,
        successVisible: findByLabels(successLabels) !== null,
        weekResetVisible: findByLabels(weekResetLabels) !== null,
        weekConfirmVisible: findByLabels(weekConfirmLabels) !== null,
      };
    },
    ["重置 5 小时额度", "Reset 5-hour quota"],
    ["重置成功", "Reset successful"],
    ["重置周额度", "Reset weekly quota"],
    ["确认重置周额度", "Confirm weekly quota reset"],
  );
}

async function waitForDialogResetState(
  predicate: (state: Awaited<ReturnType<typeof readDialogResetState>>) => boolean,
  timeoutMsg: string,
) {
  let lastState: Awaited<ReturnType<typeof readDialogResetState>> | null = null;
  try {
    await browser.waitUntil(
      async () => {
        const state = await readDialogResetState();
        lastState = state;
        return predicate(state);
      },
      { interval: 100, timeout: 10000, timeoutMsg },
    );
  } catch (error) {
    throw new Error(`${timeoutMsg}: ${JSON.stringify(lastState)}`, { cause: error });
  }
}

async function waitForMockRequest(
  predicate: (request: MockRequest) => boolean,
  timeoutMsg: string,
) {
  await browser.waitUntil(async () => (await readMockRequests()).some(predicate), {
    timeout: 10000,
    timeoutMsg,
  });
}

async function waitForLatestMockRequest(
  predicate: (request: MockRequest) => boolean,
  timeoutMsg: string,
): Promise<MockRequest> {
  let match: MockRequest | undefined;
  await browser.waitUntil(
    async () => {
      match = (await readMockRequests()).findLast(predicate);
      return Boolean(match);
    },
    { timeout: 10000, timeoutMsg },
  );
  if (!match) {
    throw new Error(timeoutMsg);
  }
  return match;
}

async function clickVisibleButtonByText(labels: string[]): Promise<void> {
  for (const button of await $$("button")) {
    if ((await button.isDisplayed()) && labels.includes((await button.getText()).trim())) {
      await button.click();
      return;
    }
  }
  throw new Error(`找不到可见按钮: ${labels.join("/")}`);
}

function daysBetweenMonitorTimes(startTime: string, endTime: string): number {
  const start = Date.parse(startTime.replace(" ", "T") + "Z");
  const end = Date.parse(endTime.replace(" ", "T") + "Z");
  return Math.floor((end - start) / 86_400_000);
}

function requireQueryValue(request: MockRequest, key: string): string {
  const value = request.query[key];
  if (!value) {
    throw new Error(`mock request 缺少 query: ${key}`);
  }
  return value;
}

function requestRangeDays(request: MockRequest): number | null {
  const startTime = request.query.startTime;
  const endTime = request.query.endTime;
  return startTime && endTime ? daysBetweenMonitorTimes(startTime, endTime) : null;
}

/** Read the account connection identity of a Provider in this window's root Host; on refresh first refresh by the current settings. */
async function readProviderConnectionKey(providerId: string, refresh = false) {
  return browser.execute(
    async (providerId: string, refresh: boolean) => {
      const element = document.querySelector('[data-testid="v4-model-config"]')!;
      let fiber = (element as any)[
        Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
      ];
      let service: any;
      while (fiber && !service) {
        service =
          fiber.memoizedProps?.value?.providerSettingsService ??
          fiber.memoizedProps?.services?.providerSettingsService;
        fiber = fiber.return;
      }
      if (!service) throw new Error("ProviderSettingsService not found");
      const view = refresh ? await service.refresh("e2e-connection-key") : await service.getView();
      return view.providers.find((provider: any) => provider.providerId === providerId)
        ?.accountState?.connectionKey as string | undefined;
    },
    providerId,
    refresh,
  );
}

async function readMockRequests(): Promise<MockRequest[]> {
  const response = await fetch(`${getMockBaseUrl()}/__e2e/coding-plan/requests`);
  const payload = (await response.json()) as { requests?: MockRequest[] };
  return payload.requests ?? [];
}

function getMockBaseUrl() {
  const baseUrl = process.env.SPARK_E2E_CODING_PLAN_MOCK_URL?.trim();
  if (!baseUrl) {
    throw new Error("SPARK_E2E_CODING_PLAN_MOCK_URL 未配置");
  }
  return baseUrl;
}

async function writeSettings(patch: Record<string, unknown>) {
  await mkdir(join(E2E_STORAGE_ROOT, "v2"), { recursive: true });
  const current = await readSettings();
  await writeFile(SETTINGS_FILE, JSON.stringify({ ...current, ...patch }, null, 2), "utf-8");
}

async function writeCredentials(patch: Record<string, unknown>) {
  await mkdir(join(E2E_STORAGE_ROOT, "v2"), { recursive: true });
  const current = await readJsonFile(CREDENTIALS_FILE);
  await writeFile(CREDENTIALS_FILE, JSON.stringify({ ...current, ...patch }, null, 2), "utf-8");
}

async function readSettings(): Promise<{
  providerFamilyConnectionSelections?: {
    bigmodel?: ProviderFamilyConnectionSelection;
    zai?: ProviderFamilyConnectionSelection;
  };
  [key: string]: unknown;
}> {
  try {
    return JSON.parse(await readFile(SETTINGS_FILE, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function readJsonFile(path: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(path, "utf-8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function assertBodyTextIncludes(values: string[]) {
  try {
    await browser.waitUntil(
      async () => {
        const bodyText = await getBodyText();
        return values.every((value) => bodyText.includes(value));
      },
      {
        timeout: 10000,
        timeoutMsg: `页面没有出现全部文本: ${values.join(" / ")}`,
      },
    );
  } catch (error) {
    throw new Error(
      `页面没有出现全部文本: ${values.join(" / ")}\n当前页面文本:\n${(await getBodyText()).slice(0, 2000)}`,
      { cause: error },
    );
  }
}

async function assertBodyTextIncludesAny(values: string[]) {
  try {
    await browser.waitUntil(
      async () => {
        const bodyText = await getBodyText();
        return values.some((value) => bodyText.includes(value));
      },
      {
        timeout: 10000,
        timeoutMsg: `页面没有出现任一文本: ${values.join(" / ")}`,
      },
    );
  } catch (error) {
    throw new Error(
      `页面没有出现任一文本: ${values.join(" / ")}\n当前页面文本:\n${(await getBodyText()).slice(0, 2000)}`,
      { cause: error },
    );
  }
}

async function assertBodyTextExcludes(values: string[]) {
  const bodyText = await getBodyText();
  for (const value of values) {
    expect(bodyText).not.toContain(value);
  }
}

function getBodyText() {
  return browser.execute(() => document.body?.innerText ?? "");
}

interface MockRequest {
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  method: string;
  path: string;
  query: Record<string, string>;
}

type ReminderNavigationWindow = Window & {
  __zcodeTabStoreE2E: {
    getState(): {
      activeTabId: string | null;
      openSettingsTab(): void;
      activateTab(id: string): void;
    };
  };
};

async function assertContextReminderHiddenInSettings(phase: "initial" | "urgent") {
  // Switch layers through the real navigation store, to avoid the pointerdown that opens the entry marking the reminder as read in advance, which would mask the Portal leak.
  const workspaceTabId = await browser.execute(() => {
    const store = (window as unknown as ReminderNavigationWindow).__zcodeTabStoreE2E;
    const id = store.getState().activeTabId;
    store.getState().openSettingsTab();
    return id;
  });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 10000 });
  await browser.waitUntil(async () => !(await isContextResetReminderVisible(phase)), {
    timeout: 5000,
    timeoutMsg: "Composer 提醒穿透到设置页",
  });
  // A click on the settings page must not consume the reminder state of a background workspace.
  await browser.execute(() =>
    document
      .querySelector('[data-testid="settings-page"]')!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
  );
  await browser.execute(
    (id) =>
      (window as unknown as ReminderNavigationWindow).__zcodeTabStoreE2E
        .getState()
        .activateTab(id!),
    workspaceTabId,
  );
  await browser.waitUntil(async () => await isContextResetReminderVisible(phase), {
    timeout: 5000,
    timeoutMsg: "设置页点击误将 Composer 提醒标记为已读",
  });
}

// Read the input of the real display component: keep the DOM and Host owner, and only observe the usage projection in the same mounted tree.
async function readComposerTeamUsageSource(): Promise<string | null> {
  return browser.execute(() => {
    const element = document.querySelector('[data-testid="v4-model-config"]');
    if (!element) return null;
    let fiber = (element as any)[
      Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
    ];
    while (fiber.return) fiber = fiber.return;
    // The Fiber on the DOM may point to alternate; the committed display must be read from React's current root.
    const pending = [fiber.stateNode.current];
    while (pending.length) {
      const node = pending.pop();
      if (Object.hasOwn(node.memoizedProps ?? {}, "codingPlanUsageRemaining"))
        return node.memoizedProps.codingPlanUsageRemaining?.selectedProviderId ?? null;
      if (node.sibling) pending.push(node.sibling);
      if (node.child) pending.push(node.child);
    }
    return null;
  });
}

// Inject request interleaving, without forging settings persistence or replacing the production menu. All changes are restored in finally.
async function installConnectionBoundaryProbe(
  mode: "logout" | "cas" | "mismatch" | "refresh-failure",
) {
  await browser.execute(async (mode) => {
    const element = document.querySelector('[data-testid="v4-model-config"]')!;
    let fiber = (element as any)[
      Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
    ];
    let services: any;
    let store: any;
    const accessors = new Set<any>();
    while (fiber) {
      const value = fiber.memoizedProps?.value;
      const candidate = value?.settingService ? value : fiber.memoizedProps?.services;
      if (candidate?.settingService) accessors.add(candidate);
      services ??= candidate;
      if (value?.getState && value.getState().setUser) store ??= value;
      fiber = fiber.return;
    }
    if (!services?.settingService) throw new Error("Workspace services not found");
    if (mode === "logout") {
      if (!store) throw new Error("Auth store not found");
      // Reason: an assertion after refresh would miss the window where the old Provider and the new user coexist; block refresh first and then log out.
      const restorers: (() => void)[] = [];
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      for (const accessor of accessors) {
        const original = accessor.providerSettingsService;
        accessor.providerSettingsService = new Proxy(original, {
          get(target, prop) {
            if (prop !== "refresh") return Reflect.get(target, prop);
            return async (...args: any[]) => {
              await blocked;
              return target.refresh(...args);
            };
          },
        });
        restorers.push(() => {
          accessor.providerSettingsService = original;
        });
      }
      const suppressedRestores: unknown[] = [];
      // The test barrier also pauses the old credential's recovery receipt, ensuring the assertion window really keeps user=null; the production auth flow is not changed.
      const pauseAuthRestore = store.subscribe((state: any) => {
        if (state.user) {
          suppressedRestores.push({ userId: state.user.id, authSessionSeq: state.authSessionSeq });
          state.setUser(null);
        }
      });
      (window as any).__logoutBoundaryRelease = async () => {
        pauseAuthRestore();
        restorers.forEach((restore) => restore());
        release();
        await services.oauthService.logoutAll();
        store.getState().setUser(null);
        await services.providerSettingsService.refresh("e2e-signed-out");
      };
      (window as any).__logoutBoundaryAuth = () => ({
        userId: store.getState().user?.id ?? null,
        authSessionSeq: store.getState().authSessionSeq,
      });
      store.getState().setUser(null);
      return;
    }
    const trace: unknown[] = [];
    let restore = () => {};
    const restorers: (() => void)[] = [];
    let injected = false;
    let armed = false;
    let recovered = false;
    let obsoleteStarted = false;
    let rejectObsolete!: (cause: Error) => void;
    const presentationListeners: ((candidate: any) => void)[] = [];
    let releasePresentation!: () => void;
    const synchronized = new Promise<void>((resolve) => {
      releasePresentation = resolve;
    });
    for (const accessor of accessors) {
      const key = mode === "cas" ? "settingService" : "modelSelectionService";
      const service = accessor[key];
      if (mode === "cas") {
        accessor[key] = new Proxy(service, {
          get(target, prop) {
            if (prop !== "update") return Reflect.get(target, prop);
            return async (patch: any, expected: any) => {
              if (armed && !injected && patch.providerFamilyConnectionSelections) {
                injected = true;
                const before = await service.get();
                await service.update(
                  {
                    providerFamilyConnectionSelections: {
                      ...before.providerFamilyConnectionSelections,
                      zai: { kind: "individual-coding-plan" },
                    },
                  },
                  {
                    providerFamilyDomain: before.providerFamilyDomain,
                    providerFamilyConnectionSelections: before.providerFamilyConnectionSelections,
                    providerFamilyDomainUpdatedAt: before.providerFamilyDomainUpdatedAt ?? 0,
                  },
                );
                trace.push({ phase: "concurrent-write", expected });
              }
              return service.update(patch, expected);
            };
          },
        });
      } else {
        accessor[key] = new Proxy(service, {
          get(target, prop) {
            if (mode === "refresh-failure" && prop === "onDidChange")
              return (listener: any) => {
                presentationListeners.push(listener);
                let delivered = false;
                return service.onDidChange((candidate: any) => {
                  // Each subscription receives the target event once; another subscription must not swallow the Composer's receipt first.
                  if (armed && delivered) return;
                  if (armed) {
                    delivered = true;
                    trace.push({ phase: "target-event", revision: candidate.revision });
                  }
                  listener(candidate);
                });
              };
            if (prop !== "getView") return Reflect.get(target, prop);
            return async (input: any) => {
              if (mode === "refresh-failure" && armed && input) {
                trace.push({ phase: "presentation-failed" });
                throw new Error("E2E presentation read failed");
              }
              if (mode === "refresh-failure" && recovered && input && !obsoleteStarted) {
                obsoleteStarted = true;
                trace.push({ phase: "obsolete-started" });
                return new Promise((_resolve, reject) => {
                  rejectObsolete = reject;
                });
              }
              const view = await service.getView(input);
              if (mode === "refresh-failure") {
                if (recovered && input)
                  trace.push({ phase: "presentation-recovered", revision: view.revision });
                if (armed) trace.push({ phase: "target-synchronized", revision: view.revision });
                return view;
              }
              if (!armed) return view;
              if (!input) {
                trace.push({ phase: "target-synchronized", revision: view.revision });
                releasePresentation();
                return view;
              }
              // Hold the display read until connection sync completes, then read the latest revision of the same owner;
              // the old ready does not belong to this receipt, and cannot be used to forge ready+mismatch.
              await synchronized;
              const latest = await service.getView(input);
              trace.push({
                phase: "ready-mismatch",
                revision: latest.revision,
                original: latest.effectiveSelection,
              });
              return {
                ...latest,
                // The fixed Flash may happen to be the target's preferred model, and a conflict is not guaranteed; replay the selection of another valid Provider.
                effectiveSelection: {
                  providerId: "e2e-upstream",
                  modelId: "deepseek-v4-flash",
                  options: { reasoningLevel: "disabled" },
                },
              };
            };
          },
        });
      }
      restorers.push(() => {
        accessor[key] = service;
      });
    }
    // The RPC method getter does not read the assignment; replace the port of the accessor and re-render, keeping the production RPC and settings lock.
    if (!store) throw new Error("Auth store not found");
    store.getState().setUser({ ...store.getState().user });
    restore = () => {
      releasePresentation();
      restorers.forEach((restore) => restore());
      store.getState().setUser({ ...store.getState().user });
    };
    Object.assign(window, {
      __connectionBoundaryProbe: {
        trace,
        restore,
        recover: () => {
          armed = false;
          recovered = true;
          trace.push({ phase: "fault-recovered" });
        },
        supersede: async () => {
          const candidate = await Array.from(accessors)[0].modelSelectionService.getView();
          presentationListeners.forEach((listener) => listener(candidate));
        },
        rejectObsolete: () => {
          trace.push({ phase: "obsolete-failed" });
          rejectObsolete(new Error("E2E obsolete presentation failed"));
        },
        arm: () => {
          armed = true;
        },
      },
    });
  }, mode);
}
