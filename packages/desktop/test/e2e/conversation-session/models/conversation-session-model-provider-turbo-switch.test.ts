import { ModelConfig, ProviderConfig } from "@spark/provider";
import { NodePersonalProviderConfigRepository } from "@spark/provider-node";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_BIGMODEL_PLAN_PROVIDER_ID,
  E2E_PLAN_DEFAULT_MODEL,
  E2E_PLAN_TURBO_MODEL,
  restartIntoWorkspace,
  seedTurboAgentStartupModel,
  seedGlobalAgentReasoningLevel,
  seedBigModelOAuthCredential,
  seedBigModelConnectionSelection,
  seedPersistedModelSelection,
  waitForDraftThoughtLevelState,
  waitForSelectedModel,
  waitForV4DraftModelConfig,
} from "#e2e/helpers/model-provider-restart";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

describe("模型 Provider Turbo 跨能力切换 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  beforeEach(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
  });

  it("I38/MP-T04: workspace 迟到回包不能污染 Turbo draft 能力", async function () {
    this.timeout(180000);
    await prepareTurboDraft("disabled");
    await selectUpstreamThoughtLevelValue("enabled");
    await browser.pause(1500);
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
    await waitForDraftThoughtLevelState({ current: "enabled", values: ["disabled", "enabled"] });
  });

  it("I39/MP-T05: GLM-5.2 切 Turbo 时原子更新思考能力", async function () {
    this.timeout(180000);
    await seedPersistedModelSelection({
      modelId: E2E_PLAN_DEFAULT_MODEL,
      providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
      reasoningLevel: "high",
    });
    await restartWithTurboProviderFixture({ thoughtLevel: "high" });
    await selectUpstreamProviderModelById(E2E_PLAN_TURBO_MODEL, {
      providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
      providerName: "BigModel Coding Plan E2E",
      providerGroupKey: JSON.stringify([
        "bigmodel",
        "team-coding-plan",
        "product-team-a",
        "org-team-a",
        "proj-team-a",
      ]),
      includePlainModelFallback: false,
    });
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
    // Bug root cause: V4 draft cross-model switching takes the toolbar projection as the display truth, and no longer writes the optimistic
    // config back to the old sparkSessionStore.configOptions. The atomic switch should read the V4 stable projection.
    await waitForV4DraftModelConfig({ model: E2E_PLAN_TURBO_MODEL, thought: "enabled" });
    await waitForDraftThoughtLevelState({ current: "enabled", values: ["disabled", "enabled"] });
  });

  it("I42/MP-T06: Turbo 切 GLM-5.2 时丢弃源模型 thought", async function () {
    this.timeout(180000);
    await seedPersistedModelSelection({
      modelId: E2E_PLAN_TURBO_MODEL,
      providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
      reasoningLevel: "enabled",
    });
    await restartWithTurboProviderFixture({
      startupModel: E2E_PLAN_TURBO_MODEL,
      thoughtLevel: "enabled",
      // I39's old Agent still holds the SQLite writer; the global preference must be isolated only after the whole process tree exits,
      // otherwise a late write-back during exit would overwrite enabled with the previous case's high.
    });
    await selectUpstreamProviderModelById(E2E_PLAN_DEFAULT_MODEL, {
      providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
      providerName: "BigModel Coding Plan E2E",
      providerGroupKey: JSON.stringify([
        "bigmodel",
        "team-coding-plan",
        "product-team-a",
        "org-team-a",
        "proj-team-a",
      ]),
      includePlainModelFallback: false,
    });
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_DEFAULT_MODEL);
    await waitForV4DraftModelConfig({ model: E2E_PLAN_DEFAULT_MODEL, thought: "max" });
    await waitForDraftThoughtLevelState({
      current: "max",
      values: ["disabled", "high", "max"],
    });
  });
});

async function prepareTurboDraft(thoughtLevel: "disabled" | "enabled") {
  await seedPersistedModelSelection({
    modelId: E2E_PLAN_TURBO_MODEL,
    providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
    reasoningLevel: thoughtLevel,
  });
  await restartWithTurboProviderFixture({
    startupModel: E2E_PLAN_TURBO_MODEL,
    thoughtLevel,
  });
  await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
  await waitForDraftThoughtLevelState({ current: thoughtLevel, values: ["disabled", "enabled"] });
}

async function restartWithTurboProviderFixture(options: {
  startupModel?: string;
  thoughtLevel: "disabled" | "enabled" | "high";
}) {
  // Bug root cause: when a direct seed runs concurrently with the old Host/Agent's exit write-back, the new provider catalog would be
  // overwritten by the old snapshot. Put all disk fixtures into the same barrier after the Electron process tree exits.
  await restartIntoWorkspace({
    afterElectronProcessExit: async () => {
      await seedBigModelConnectionSelection({
        kind: "team-coding-plan",
        productId: "product-team-a",
        organizationId: "org-team-a",
        projectId: "proj-team-a",
      });
      await seedBigModelOAuthCredential();
      // These two models have left the account default catalog; the capability switch spec declares its members itself, and keeps using the real Built-in Option Spec.
      const repository = new NodePersonalProviderConfigRepository({
        filePath: getE2EAppDataPaths().configFile,
        pollingIntervalMs: false,
      });
      try {
        const models = [E2E_PLAN_DEFAULT_MODEL, E2E_PLAN_TURBO_MODEL];
        await repository.update((current) => ({
          ...current,
          providers: current.providers.setRule({
            providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
            config: (
              current.providers.get(E2E_BIGMODEL_PLAN_PROVIDER_ID) ?? new ProviderConfig()
            ).overlay(new ProviderConfig({ personalModelIds: models })),
          }),
          models: models.reduce(
            (rules, modelId) =>
              rules.setExact(
                E2E_BIGMODEL_PLAN_PROVIDER_ID,
                modelId,
                (
                  rules.getExact(E2E_BIGMODEL_PLAN_PROVIDER_ID, modelId) ?? new ModelConfig()
                ).overlay(new ModelConfig({ enabled: true })),
              ),
            current.models,
          ),
        }));
      } finally {
        repository.dispose();
      }
      if (options.startupModel) {
        await seedTurboAgentStartupModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, options.startupModel);
      }
      await seedGlobalAgentReasoningLevel(options.thoughtLevel);
    },
  });
}
