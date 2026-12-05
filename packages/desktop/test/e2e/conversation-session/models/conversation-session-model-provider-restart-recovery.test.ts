import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TID_V4_COMPOSER_INPUT, TID_V4_COMPOSER_SEND } from "@spark/shared/test-ids";
import {
  clearAppData,
  setInputValueByTestIdDom,
  getE2EAppDataPaths,
  readSettings,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  assertUpstreamRequestCapture,
  waitForUpstreamNetworkCapture,
  waitForUpstreamNetworkRequestStarted,
} from "#e2e/helpers/upstream-capture";
import {
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
  selectRegistryProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_BIGMODEL_PLAN_PROVIDER_ID,
  E2E_BIGMODEL_START_PROVIDER_ID,
  E2E_PLAN_NON_DEFAULT_MODEL,
  restartIntoWorkspace,
  seedBigModelOAuthCredential,
  seedBigModelConnectionSelection,
  seedPersistedModelSelection,
  seedReplayProvider,
  waitForSelectedModel,
} from "#e2e/helpers/model-provider-restart";
import {
  E2E_REPLY_TOKEN,
  getV4ModelConfig,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Model,
  waitForV4ComposerSelectionReady,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("模型 Provider 重启恢复 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  beforeEach(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
    await seedReplayProvider({
      id: UPSTREAM_PROVIDER_ID,
      models: [{ id: UPSTREAM_MODEL, reasoningLevel: { values: ["high", "max"], map: "{}" } }],
      name: "Upstream E2E",
    });
  });

  it("I25/MP-R01: 重启保留仍可用的 上游 last-selected", async function () {
    this.timeout(180000);
    await seedPersistedModelSelection({
      modelId: UPSTREAM_MODEL,
      providerId: UPSTREAM_PROVIDER_ID,
      reasoningLevel: "max",
    });
    await restartIntoWorkspace();
    await waitForSelectedModel(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
    await waitForRestartedDraftModelReady(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
    await assertRequestUsesModel("E2E_MODEL_PROVIDER_RESTART_R01", UPSTREAM_MODEL);
  });

  it("I26/MP-R02: 重启保留当前 Plan 内非首个模型", async function () {
    this.timeout(180000);
    // Bug root cause: a running Host persists the in-memory connection selection on exit; if the fixture first
    // writes setting.json directly, the exit phase would overwrite the Individual selection back to the previous Team state.
    // As in a real cold start, the account selection and credentials must both be written after the process exit barrier.
    await restartIntoWorkspace({
      afterElectronProcessExit: async () => {
        await seedBigModelConnectionSelection({
          kind: "team-coding-plan",
          productId: "product-team-a",
          organizationId: "org-team-a",
          projectId: "proj-team-a",
        });
        await seedBigModelOAuthCredential();
      },
    });
    // An uncommitted reselection is saved only with a non-empty text draft, and a blank Composer restart reads the original Recent.
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "E2E_MODEL_PROVIDER_RESTART_R02 draft");
    await waitForV4ComposerSelectionReady();
    // The merged menu shows only the current Provider's models; switch through the Provider submenu and then select the target model.
    await selectRegistryProviderModelById(E2E_PLAN_NON_DEFAULT_MODEL, {
      providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
      providerGroupKey: JSON.stringify([
        "bigmodel",
        "team-coding-plan",
        "product-team-a",
        "org-team-a",
        "proj-team-a",
      ]),
      includePlainModelFallback: false,
    });
    await selectUpstreamThoughtLevelValue("max");
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_NON_DEFAULT_MODEL);
    await restartIntoWorkspacePreservingProfile(getE2EAppDataPaths().workspace);
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_NON_DEFAULT_MODEL);
    // Todo88: inject the old connection fields of the same Team only after exit; the new-field seed must not pass for an upgrade migration.
    const settingsPath = join(getE2EAppDataPaths().appDataDir, "setting.json");
    for (const key of [
      "team-plan:builtin:bigmodel-coding-plan:product-team-a:org-team-a:proj-team-a",
      "team-plan:builtin:bigmodel-coding-plan:product-team-a:proj-team-a",
    ]) {
      const legacyKeys = { bigmodel: key };
      await restartIntoWorkspacePreservingProfile(getE2EAppDataPaths().workspace, {
        afterElectronProcessExit: async () => {
          const settings = JSON.parse(await readFile(settingsPath, "utf8"));
          delete settings.providerFamilyConnectionSelections;
          await writeFile(
            settingsPath,
            JSON.stringify({
              ...settings,
              modelProviderFamilyModes: { bigmodel: "oauth" },
              modelProviderFamilySelectedKeys: legacyKeys,
            }),
          );
        },
      });
      await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_NON_DEFAULT_MODEL);
      expect((await readSettings()).providerFamilyConnectionSelections?.bigmodel).toEqual({
        kind: "team-coding-plan",
        productId: "product-team-a",
        organizationId: "org-team-a",
        projectId: "proj-team-a",
      });
      expect(
        JSON.parse(await readFile(settingsPath, "utf8")).modelProviderFamilySelectedKeys,
      ).toEqual(legacyKeys);
    }
    await assertPlanRequest("E2E_MODEL_PROVIDER_RESTART_R02");
  });

  it("I27/MP-R03: 同 Family 的失效旧选择留空，手动选择后可发送", async function () {
    this.timeout(180000);
    await seedPersistedModelSelection({
      modelId: E2E_PLAN_NON_DEFAULT_MODEL,
      providerId: E2E_BIGMODEL_START_PROVIDER_ID,
      reasoningLevel: "max",
    });
    await restartWithTeamPlanSelection();
    await assertUnavailableSelectionRequiresUserChoice();
    await assertRequestUsesModel("E2E_MODEL_PROVIDER_RESTART_R03", UPSTREAM_MODEL);
  });

  it("I28/MP-R04: 已不可用 last-selected 留空，手动选择后可发送", async function () {
    this.timeout(180000);
    await seedPersistedModelSelection({
      modelId: "upstream-removed-e2e",
      providerId: UPSTREAM_PROVIDER_ID,
      reasoningLevel: "max",
    });
    await restartWithTeamPlanSelection();
    await assertUnavailableSelectionRequiresUserChoice();
    await assertRequestUsesModel("E2E_MODEL_PROVIDER_RESTART_R04", UPSTREAM_MODEL);
  });
});

async function restartWithTeamPlanSelection() {
  await restartIntoWorkspace({
    afterElectronProcessExit: async () => {
      await seedBigModelConnectionSelection({
        kind: "team-coding-plan",
        productId: "product-team-a",
        organizationId: "org-team-a",
        projectId: "proj-team-a",
      });
      await seedBigModelOAuthCredential();
    },
  });
}

async function assertRequestUsesModel(marker: string, model: string) {
  const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
  await sendV4Prompt(prompt);
  // Bug root cause: after restart the toolbar hydrates earlier than the draft runtime binding completes; the old case
  // waited directly for complete capture after sending, and could not tell "the click did not enter the runtime" from "the request response is slow".
  // request-start is the physical admission barrier, and complete capture then handles the model and response assertions.
  await waitForUpstreamNetworkRequestStarted(marker);
  const capture = await waitForUpstreamNetworkCapture(marker);
  assertUpstreamRequestCapture(capture, { expectedText: prompt, model });
  await waitForV4TimelineContaining(E2E_REPLY_TOKEN);
  await waitForV4Pane((snapshot) => !snapshot.canStop, `${marker} 没有完成`, 90000);
}

async function waitForRestartedDraftModelReady(provider: string, model: string) {
  await waitForV4ComposerSelectionReady();
  let latest = await getV4ModelConfig();
  let stableSince = 0;
  await browser.waitUntil(
    async () => {
      latest = await getV4ModelConfig();
      const matched =
        latest.source === "composer" && latest.provider === provider && latest.model === model;
      if (!matched) {
        stableSince = 0;
        return false;
      }
      stableSince ||= Date.now();
      return Date.now() - stableSince >= 300;
    },
    {
      timeout: 30000,
      timeoutMsg: `重启后的 draft provider/runtime 没有稳定就绪: ${JSON.stringify({
        expected: { model, provider },
        latest,
      })}`,
    },
  );
}

async function assertPlanRequest(marker: string) {
  const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
  await sendV4Prompt(prompt);
  await waitForV4TimelineContaining(E2E_REPLY_TOKEN);
  await waitForV4Pane((snapshot) => !snapshot.canStop, `${marker} 没有完成`, 90000);
}

async function assertUnavailableSelectionRequiresUserChoice() {
  // Todo 71 has canceled the auto fallback of an invalid selection; verify send being disabled and the user's explicit repair, and do not wait for the default model.
  await browser.waitUntil(async () => !(await getV4ModelConfig()).model, {
    timeout: 30_000,
    timeoutMsg: "失效模型不应自动回退到默认模型",
  });
  await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "E2E_INVALID_SELECTION_NOT_SENT");
  expect(await $(`[data-testid="${TID_V4_COMPOSER_SEND}"]`).isEnabled()).toBe(false);
  await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");
  await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL, "max");
  await waitForRestartedDraftModelReady(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
}
