// M4 gate: switchModelConfig (the v4 control bar's model config form).
// Evidence layer L3: establish a session → fill in the provider/model/thought apply → switchModelConfig command →
// v4-bridge → app.setModel + emitModelSelected → ModelSelected event → reducer onModelSelected →
// config.provider/model/thought update (the first model selection produces no marker) → the control bar's data-* sync.
// Prove the whole model switch chain (ModelSelected re-emit + config projection + generic config form UI).
import { clearAppData } from "#e2e/helpers/desktop-app";
import { UPSTREAM_MODEL, UPSTREAM_PROVIDER_ID } from "#e2e/helpers/upstream-provider";
import {
  getV4ModelConfig,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Model,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 M4 门禁：switchModelConfig", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("建立 session → 应用模型配置（thought=max）→ config 投影更新", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_MODEL_SWITCH_SEED 建立会话");
    await waitForV4TimelineContaining("V4_MODEL_SWITCH_SEED_OK", 45000);
    await waitForV4Pane(
      (s) => s.sessionId !== "draft" && s.sessionId !== null,
      "会话没有建立",
      45000,
    );

    // Switch to the already registered current model + thought=max (ensuring the setModel catalog resolution succeeds)
    await switchV4Model(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL, "max");

    // The config projection updates to the target value
    await browser.waitUntil(
      async () => {
        const cfg = await getV4ModelConfig();
        return cfg.model === UPSTREAM_MODEL && cfg.thought === "max";
      },
      { timeout: 30000, timeoutMsg: "模型 config 没有更新为目标值" },
    );
    const cfg = await getV4ModelConfig();
    expect(cfg.provider).toBe(UPSTREAM_PROVIDER_ID);
    expect(cfg.model).toBe(UPSTREAM_MODEL);
    expect(cfg.thought).toBe("max");
  });
});
