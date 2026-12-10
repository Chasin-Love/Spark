import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  decodeSparkBuiltinRelease,
  NodePersonalProviderConfigRepository,
} from "@spark/provider-node";
import {
  TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_MODEL_PROVIDER_API_KEY_INPUT,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_API_FORMAT_TRIGGER,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { restartIntoWorkspace, seedReplayProvider } from "#e2e/helpers/model-provider-restart";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

describe("Todo149 OpenCode Go 模板创建", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });
  it("G149-01：按协议创建并保存假 Key，保留成员和个人身份", async function () {
    this.timeout(150_000);
    const builtinPath =
      process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE?.trim() ||
      resolve(process.cwd(), "../../config/provider/forge-builtin.json");
    const release = decodeSparkBuiltinRelease(JSON.parse(await readFile(builtinPath, "utf8")));
    const repository = new NodePersonalProviderConfigRepository({
      filePath: getE2EAppDataPaths().configFile,
      pollingIntervalMs: false,
    });
    try {
      await prepareV4ConversationE2E({ skipProvider: true });
      await restartIntoWorkspace({
        afterElectronProcessExit: () =>
          seedReplayProvider({
            id: "e2e-go-seed",
            name: "E2E Go seed",
            apiKey: "E2E_GO_FAKE",
            baseURL: "https://e2e.invalid/v1",
            models: [],
          }),
      });
      await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"));
      for (const [templateId, format] of [
        ["opencode-go-chat", /Chat Completions/i],
        ["opencode-go-messages", /Anthropic Messages/i],
        ["opencode-go-responses", /Responses/i],
      ] as const) {
        // A catalog expansion once broke the fixed-count assertion; check the full membership from the config loaded this run, avoiding an equal count with a missing model.
        const expectedModels =
          release.config.providerTemplates.get(templateId)!.config.builtinModelIds!;
        expect(expectedModels.length).toBeGreaterThan(0);
        const before = new Set((await repository.read()).providers.keys());
        await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON);
        const card = $(
          `[data-provider-template-group="other"] [data-testid="${testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, templateId)}"]`,
        );
        await card.waitForExist({ timeout: 15_000 });
        await card.scrollIntoView({ block: "center" });
        await card.click();
        let providerId = "";
        await browser.waitUntil(
          async () => {
            providerId =
              (await repository.read()).providers.keys().find((id) => !before.has(id)) ?? "";
            return providerId !== "";
          },
          { timeout: 15_000 },
        );
        await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${providerId}`));
        await browser.waitUntil(
          async () =>
            (await $(`[data-testid="${TID_MODEL_PROVIDER_BASE_URL_INPUT}"]`).getValue()) ===
            "https://opencode.ai/zen/go/v1",
          { timeout: 15_000 },
        );
        expect(
          await $(`[data-testid="${TID_MODEL_PROVIDER_API_FORMAT_TRIGGER}"]`).getText(),
        ).toMatch(format);
        await $(`[data-model-provider-model-id="${expectedModels[0]}"]`).waitForExist({
          timeout: 15_000,
        });
        const actualModels = await $$("[data-model-provider-model-id]").map((row) =>
          row.getAttribute("data-model-provider-model-id"),
        );
        expect(actualModels.sort()).toEqual([...expectedModels].sort());
        // The English copy is Get API key; the old case-sensitive assertion could not find the actual button in an English environment.
        expect(
          await $$(
            '//button[normalize-space(.)="获取 API Key" or normalize-space(.)="Get API key"]',
          ).length,
        ).toBe(1);
        const key = $(`[data-testid="${TID_MODEL_PROVIDER_API_KEY_INPUT}"]`);
        await key.setValue("E2E_GO_FAKE_KEY");
        await browser.keys("Tab");
        await browser.waitUntil(
          async () => {
            const access = (await repository.read()).providers.get(providerId)?.access;
            return access?.type === "api-key" && access.apiKey === "E2E_GO_FAKE_KEY";
          },
          { timeout: 15_000 },
        );
        expect((await repository.read()).providers.getRule(providerId)?.templateId).toBe(
          templateId,
        );
        // A fake Key only verifies creation and saving, and neither clicks the connection test nor sends chat; the protocol wire is verified by the offline Adapter cases.
      }
    } finally {
      repository.dispose();
    }
  });
});
