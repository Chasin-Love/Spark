// DMM-09: migration of an account plan draft is judged by the current effective connection; for the spec see docs/chat/draft-model-migration.md.
// The original selection is saved as a personal Coding Plan, and the current connection is a team plan; the View maps the effective Provider to the team plan,
// and after migration the original providerId is still kept, with requests sent by the current connection. The rules are delivered through the team mock's client/configs.
import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import {
  TID_CHAT_MODEL_GUIDE,
  TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM,
  TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
} from "#e2e/helpers/desktop-app";
import {
  readBigModelConnectionSelection,
  restartIntoWorkspace,
  seedBigModelConnectionSelection,
  seedBigModelOAuthCredential,
  waitForPlanModelIoRequest,
  waitForSelectedModel,
} from "#e2e/helpers/model-provider-restart";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { sel } from "#e2e/helpers/selectors";
import {
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
} from "#e2e/helpers/v4-conversation";

const individual = BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan;
const team = BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan;
const SOURCE_MODEL = "GLM-5.3-Flash";
const TARGET_MODEL = "GLM-5.3";
const TEAM_CONNECTION_KEY = "team:bigmodel:product-team-a:org-team-a:proj-team-a";
// The model can only be a public model already in the team mock catalog; the bubble copy stays neutral and describes no release plan.
const NOTICE_ZH_CN = "E2E 账号套餐文案：草稿模型已按服务端规则切换";

async function setMockClientConfigs(configs: Record<string, unknown>) {
  const baseUrl = process.env.SPARK_E2E_CODING_PLAN_MOCK_URL?.trim();
  if (!baseUrl) throw new Error("coding plan team mock 未启动，无法下发 client/configs");
  const response = await fetch(`${baseUrl}/__e2e/coding-plan/client-configs`, {
    body: JSON.stringify({ configs }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw new Error(`下发 client/configs 失败：status=${response.status}`);
}

async function selectConnection(key: string) {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), { timeout: 15000 });
  await clickTestIdByDom(
    testId(TID_MODEL_PROVIDER_NAV_ITEM, `preset:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan}`),
    { timeout: 30000 },
  );
  await clickTestIdByDom(TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER, { timeout: 15000 });
  const option = await $(sel(testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, key)));
  await option.waitForDisplayed({ timeout: 30000 });
  await option.click();
  const expectedKind = key.startsWith("team:") ? "team-coding-plan" : "individual-coding-plan";
  await browser.waitUntil(
    async () => (await readBigModelConnectionSelection())?.kind === expectedKind,
    { timeout: 15000, timeoutMsg: `连接方式尚未保存：${key}` },
  );
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15000 });
}

async function readProjectRecent() {
  return browser.execute((workspacePath) => {
    const state = (
      window as Window & {
        __forgeSessionStoreE2E?: {
          getState(): { workspaces: Record<string, { draftProjectId?: string | null }> };
        };
      }
    ).__forgeSessionStoreE2E?.getState().workspaces[workspacePath];
    const key = `spark-composer-recent:v2:${JSON.stringify(["desktop", "local", state?.draftProjectId ?? null])}`;
    const raw = window.localStorage.getItem(key);
    return { key, value: raw ? (JSON.parse(raw) as Record<string, unknown>) : null };
  }, DEFAULT_WORKSPACE);
}

describe("草稿模型迁移：账号套餐与连接重映射", () => {
  after(async () => {
    await setMockClientConfigs({}).catch(() => {});
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DMM-09：个人套餐原选择在团队连接下按有效 Provider 迁移，保留原 providerId", async () => {
    // The Host caches client/configs by the refresh interval; the rules must be in place before the app first reads them,
    // otherwise the first-round "no rules" snapshot would not be requested again within the default one hour (this is exactly the product's cache contract).
    await setMockClientConfigs({
      draftModelMigration: {
        revision: 1,
        targetModelId: TARGET_MODEL,
        sourceModelIds: [SOURCE_MODEL],
        notice: { "zh-CN": NOTICE_ZH_CN },
      },
    });
    await prepareV4ConversationE2E({ skipProvider: true });
    await restartIntoWorkspace({
      afterElectronProcessExit: async () => {
        await seedBigModelConnectionSelection({ kind: "individual-coding-plan" });
        await seedBigModelOAuthCredential();
      },
    });
    // The rules have only Chinese copy; the app language must be pinned before constructing Recent, so that on an English system it does not migrate without showing the prompt.
    await pinE2ELocale("zh-CN");
    await selectConnection(`coding-plan:${individual}`);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    const { key: recentKey } = await readProjectRecent();
    // Recent is written only by a real send; here directly construct the historical default of "personal plan + source model" as the precondition.
    await browser.execute(
      (key, providerId, modelId) =>
        window.localStorage.setItem(
          key,
          JSON.stringify({
            modelSelection: { providerId, modelId, options: { reasoningLevel: "high" } },
            mode: "build",
            order: 1,
          }),
        ),
      recentKey,
      individual,
      SOURCE_MODEL,
    );
    // Switch to the team connection: the original selection is still the personal plan, and the View maps it to the current team plan.
    await selectConnection(TEAM_CONNECTION_KEY);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForSelectedModel(team, TARGET_MODEL);
    const guide = $(`[data-testid="${TID_CHAT_MODEL_GUIDE}"]`);
    await guide.waitForDisplayed({ timeout: 15000 });
    expect((await guide.getText()).trim()).toBe(NOTICE_ZH_CN);
    // The original providerId is kept: when the connection switches again it is still mapped by the current connection, and the team plan is not hard-coded into the intent.
    const recent = await readProjectRecent();
    expect(recent.value).toEqual({
      modelSelection: {
        providerId: individual,
        modelId: TARGET_MODEL,
        options: { reasoningLevel: "high" },
      },
      mode: "build",
      order: 1,
    });

    await sendV4PromptAndWaitAccepted(
      "E2E_DMM09_SEND: Reply briefly.",
      "E2E_DMM09_SEND",
      "账号套餐迁移后的首发未接纳",
      20000,
    );
    const request = await waitForPlanModelIoRequest("E2E_DMM09_SEND");
    expect(request?.model).toBe(TARGET_MODEL);
  });
});
