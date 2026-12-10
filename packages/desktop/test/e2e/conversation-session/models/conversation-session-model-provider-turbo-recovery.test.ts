import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { ModelConfig, ProviderConfig } from "@spark/provider";
import { NodePersonalProviderConfigRepository } from "@spark/provider-node";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { refreshSeededOpenAIProvidersThroughSettings } from "#e2e/helpers/custom-openai-provider";
import {
  UPSTREAM_MODEL,
  UPSTREAM_SECONDARY_MODEL,
  UPSTREAM_PROVIDER_ID,
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_BIGMODEL_PLAN_PROVIDER_ID,
  E2E_PLAN_TURBO_MODEL,
  restartIntoWorkspace,
  restartIntoWorkspacePreservingProfile,
  seedTurboAgentStartupModel,
  seedBigModelOAuthCredential,
  seedBigModelConnectionSelection,
  seedGlobalAgentReasoningLevel,
  seedPersistedModelSelection,
  waitForDraftThoughtLevelState,
  waitForLastSelectedAgentConfig,
  waitForPlanModelIoRequest,
  waitForSelectedModel,
} from "#e2e/helpers/model-provider-restart";
import {
  E2E_REPLY_TOKEN,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("模型 Provider Turbo 重启恢复 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  before(async () => {
    await skipOccupationOnboardingIfPresent();
  });

  beforeEach(async () => {
    await prepareV4ConversationE2E({ skipProvider: true });
  });

  for (const binary of [false, true]) {
    it(`${binary ? "binary" : "sole enabled"} effort status presentation`, async function () {
      this.timeout(180000);
      await seedPersistedModelSelection({
        providerId: UPSTREAM_PROVIDER_ID,
        modelId: UPSTREAM_MODEL,
        reasoningLevel: "enabled",
      });
      await restartIntoWorkspace({
        afterElectronProcessExit: async () => {
          const repository = new NodePersonalProviderConfigRepository({
            filePath: getE2EAppDataPaths().configFile,
            pollingIntervalMs: false,
          });
          try {
            await repository.update((current) => ({
              ...current,
              models: current.models.setExact(
                UPSTREAM_PROVIDER_ID,
                UPSTREAM_MODEL,
                ModelConfig.fromData({
                  enabled: true,
                  optionSpecs: {
                    reasoningLevel: { values: binary ? ["disabled", "enabled"] : ["enabled"] },
                  },
                }),
              ),
            }));
          } finally {
            repository.dispose();
          }
          await seedGlobalAgentReasoningLevel("enabled");
        },
      });
      await selectUpstreamProviderModelById(UPSTREAM_SECONDARY_MODEL);
      await selectUpstreamProviderModelById(UPSTREAM_MODEL);
      await waitForSelectedModel(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
      const trigger = $('[data-testid="chat-model-select-trigger"]');
      await trigger.click();
      if (binary) {
        const slider = $('[data-testid="composer-thought-slider"]');
        await slider.waitForDisplayed();
        expect(await slider.getAttribute("max")).toBe("1");
        await slider.click();
        await browser.keys("Home");
        await browser.waitUntil(async () => (await slider.getValue()) === "0");
        expect(await slider.getAttribute("aria-valuetext")).toMatch(/Off|关闭/);
        await browser.keys("End");
        await browser.waitUntil(async () => (await slider.getValue()) === "1");
        expect(await slider.getAttribute("aria-valuetext")).toMatch(/On|开启/);
      } else {
        await $('[data-testid="composer-thought-value"]').waitForDisplayed();
        expect(await $('[data-testid="composer-thought-value"]').getText()).toMatch(/On|开启/);
        expect(await $('[data-testid="composer-thought-slider"]').isExisting()).toBe(false);
        expect(await $('[data-testid="composer-effort-shortcut"]').isExisting()).toBe(false);
      }
      expect(await $('[data-testid="composer-thought-switch"]').isExisting()).toBe(false);
      await browser.keys("Escape");
      await browser.waitUntil(
        async () => (await trigger.getAttribute("aria-expanded")) === "false",
      );
      await waitForSelectedModel(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
    });
  }

  it("I35/MP-T01: Turbo off 重启后保持二态思考能力", async function () {
    this.timeout(180000);
    await restartWithTurboProviderFixture();
    await selectTurboBeforeRestart("disabled");
    await restartIntoWorkspacePreservingProfile();
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
    await waitForDraftThoughtLevelState({ current: "disabled", values: ["disabled", "enabled"] });
  });

  it("I36/MP-T02: Turbo enabled 重启后首发保持模型和思考档位", async function () {
    this.timeout(180000);
    await restartWithTurboProviderFixture();
    await selectTurboBeforeRestart("enabled");
    await restartIntoWorkspacePreservingProfile();
    await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
    await waitForDraftThoughtLevelState({ current: "enabled", values: ["disabled", "enabled"] });
    const marker = "E2E_MODEL_PROVIDER_RESTART_T02";
    const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(prompt);
    await waitForV4TimelineContaining(E2E_REPLY_TOKEN);
    const request = await waitForPlanModelIoRequest(marker);
    expect(request?.model).toBe(E2E_PLAN_TURBO_MODEL);
    expect(request?.thinking?.type).toBe("enabled");
  });

  it("I37/MP-T03: Turbo 二态连续切换时模型保持稳定", async function () {
    this.timeout(180000);
    await prepareTurboDraft("disabled");
    for (const thoughtLevel of ["enabled", "disabled"] as const) {
      const trigger = $('[data-testid="chat-model-select-trigger"]');
      await trigger.click();
      const slider = $('[data-testid="composer-thought-slider"]');
      await slider.waitForDisplayed();
      expect(await $('[data-testid="composer-thought-switch"]').isExisting()).toBe(false);
      expect(await $('[data-testid="composer-thought-endpoints"]').isExisting()).toBe(false);
      await slider.click();
      await browser.keys(thoughtLevel === "enabled" ? "End" : "Home");
      await browser.waitUntil(
        async () => (await slider.getValue()) === (thoughtLevel === "enabled" ? "1" : "0"),
      );
      expect(await trigger.getAttribute("aria-expanded")).toBe("true");
      await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
      await waitForDraftThoughtLevelState({
        current: thoughtLevel,
        values: ["disabled", "enabled"],
      });
      await browser.performActions([
        {
          type: "pointer",
          id: "effort-outside",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", duration: 0, x: 4, y: 100 },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ]);
      await browser.releaseActions();
      await browser.waitUntil(
        async () => (await trigger.getAttribute("aria-expanded")) === "false",
      );
    }
  });
});

async function prepareTurboDraft(thoughtLevel: "disabled" | "enabled") {
  await restartWithTurboProviderFixture();
  // I37 verifies only the consecutive two-state switch of the current deferred draft; cold-start recovery is covered by I35/I36.
  // The old preparation flow restarted the App additionally, cross-multiplying the DOMStorage/SQLite cold-start race error into this case.
  await selectTurboDraft(thoughtLevel);
}

async function restartWithTurboProviderFixture() {
  // Bug root cause: a running Host/Agent writes the loaded old provider snapshot back to disk during exit;
  // if the direct seed happens while the process is alive, Turbo would be overwritten by the old snapshot before the next cold start.
  // Write uniformly inside the Electron process tree exit barrier, so the new process is the only reader/writer.
  await restartIntoWorkspace({
    afterElectronProcessExit: async () => {
      await seedBigModelConnectionSelection({
        kind: "team-coding-plan",
        productId: "product-team-a",
        organizationId: "org-team-a",
        projectId: "proj-team-a",
      });
      await seedBigModelOAuthCredential();
      // Turbo is no longer in the current account's default model catalog; add it explicitly to the isolated config and enable it, without relying on the online default catalog.
      const repository = new NodePersonalProviderConfigRepository({
        filePath: getE2EAppDataPaths().configFile,
        pollingIntervalMs: false,
      });
      try {
        await repository.update((current) => ({
          ...current,
          providers: current.providers.setRule({
            providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
            config: (
              current.providers.get(E2E_BIGMODEL_PLAN_PROVIDER_ID) ?? new ProviderConfig()
            ).overlay(new ProviderConfig({ personalModelIds: [E2E_PLAN_TURBO_MODEL] })),
          }),
          models: current.models.setExact(
            E2E_BIGMODEL_PLAN_PROVIDER_ID,
            E2E_PLAN_TURBO_MODEL,
            (
              current.models.getExact(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL) ??
              new ModelConfig()
            ).overlay(new ModelConfig({ enabled: true })),
          ),
        }));
      } finally {
        repository.dispose();
      }
    },
  });
}

async function selectTurboBeforeRestart(thoughtLevel: "disabled" | "enabled") {
  await selectTurboDraft(thoughtLevel);
  // The Replay dynamic provider has no full relational data of the formal built-in Coding Plan, and the Agent log would record
  // session.model_selection.persist_failed(FK), so the on-disk side effect missing from this fixture must not
  // be treated as a precondition of the recovery case. After the real UI/Agent state is confirmed, fill in the renderer's atomic preference tuple,
  // so this case focuses on verifying whether the next startup correctly consumes that persisted state.
  await seedPersistedModelSelection({
    modelId: E2E_PLAN_TURBO_MODEL,
    providerId: E2E_BIGMODEL_PLAN_PROVIDER_ID,
    reasoningLevel: thoughtLevel,
  });
  await waitForLastSelectedAgentConfig({
    model: E2E_PLAN_TURBO_MODEL,
    thoughtLevel,
  });
  // A real user switch also synchronously writes the Agent's global reasoningLevel; the E2E's dynamic provider
  // session store does not guarantee keeping this side effect across Agent processes, so fill in the state after the schema is ready.
  await seedGlobalAgentReasoningLevel(thoughtLevel);
  await seedTurboAgentStartupModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
}

async function selectTurboDraft(thoughtLevel: "disabled" | "enabled") {
  // Reason for the fix: writing localStorage directly only forges the renderer preference, and does not trigger the synchronization of the real selection action with
  // the deferred session / Agent state; after restart the old workspace model would overwrite that preference in reverse.
  // Go through real toolbar interaction here, so the precondition state matches exactly the user manually selecting Turbo + a thinking level.
  // The built-in Coding Plan shows the product's fixed name on the settings page, so the fixture name cannot be used to judge that refresh is done;
  // opening the provider section itself already triggers getAll(); after returning to the workspace, wait for the toolbar catalog to converge.
  await refreshSeededOpenAIProvidersThroughSettings([]);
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
  // After switching Turbo the UI first projects the default level; if the target happens to equal the projected value, the generic helper would
  // return directly because it is "already selected", and would not actually send a reasoning_effort update. Switch to the opposite level first and then
  // switch back to the target, to ensure both the disabled/enabled cases establish persisted state produced by real user interaction.
  await selectUpstreamThoughtLevelValue(thoughtLevel === "enabled" ? "disabled" : "enabled");
  await selectUpstreamThoughtLevelValue(thoughtLevel);
  await waitForSelectedModel(E2E_BIGMODEL_PLAN_PROVIDER_ID, E2E_PLAN_TURBO_MODEL);
  await waitForDraftThoughtLevelState({
    current: thoughtLevel,
    values: ["disabled", "enabled"],
  });
}
