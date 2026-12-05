// State B: the plugin MCP skill is installed and enabled.
// Proof: after the e2e-plugin-mcp-ping plugin is imported/installed and enabled, the agent will
// 1) register the plugin MCP tool into the model request's tools array;
// 2) allow the model to call it in a real conversation round;
// 3) the chat shows the corresponding tool-call block.
// Before wdio starts, a record with installPath has already been written to <E2E_HOME>/.spark/cli/plugins/installed_plugins.json
// and config.json#plugins.enabledPlugins[id] is explicitly set to true.
// (An installed plugin has defaultEnabled=false, so it must be explicitly turned on to make
// NodePluginAdapter.resolveEnabled return true.)
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  E2E_REPLY_TOKEN,
  prepareV4ConversationE2E,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4ComposerText,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { waitForToolCallBlockByToolName } from "#e2e/helpers/conversation-session-tool";
import { waitForUpstreamRequestContaining } from "#e2e/helpers/conversation-session-network";
import { ensureToolCrossProductFullAccessMode } from "#e2e/helpers/conversation-session-tool-cross-product";
import {
  PLUGIN_MCP_TOOL_NAME,
  captureArtifactAdvertisesToolName,
  findUpstreamRequestContaining,
} from "#e2e/helpers/plugin-mcp-skill";

const INSTALLED_ENABLED_TIMEOUT_MS = 180000;

describe("会话区 插件 MCP Skill 生命周期 E2E / 已安装并启用", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("plugin 已安装并启用时：请求 tools 数组含 mcp__plugin_e2e-plugin-mcp-ping_ping__ping，chat 出现对应 tool-call block", async function () {
    this.timeout(INSTALLED_ENABLED_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    await startNewV4Draft();
    // A new draft has its own permission selection, which must be set on the target draft, and must not carry over from the previous draft.
    await ensureToolCrossProductFullAccessMode();

    const runId = Date.now();
    const marker = `E2E_PLUGIN_MCP_PING_INSTALLED_ENABLED_${runId}`;
    const prompt = `${marker}: Call the ${PLUGIN_MCP_TOOL_NAME} tool exactly once with message "${marker}", then reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;

    await sendV4Prompt(prompt);
    await waitForV4ComposerText("", "已安装并启用 首发后输入框没有清空");
    await waitForV4UserMessageContaining(prompt);
    await waitForUpstreamRequestContaining(marker, 60000);

    const requestRecord = await findUpstreamRequestContaining(marker, 60000);
    expect(requestRecord).not.toBeNull();
    if (!requestRecord) return;
    // Strong evidence: the model request's tools array must contain the plugin MCP tool.
    expect(captureArtifactAdvertisesToolName(requestRecord.requestJson, PLUGIN_MCP_TOOL_NAME)).toBe(
      true,
    );

    // After finishing quickly the tool card collapses, so reuse the waiter that expands the work record.
    const block = await waitForToolCallBlockByToolName(PLUGIN_MCP_TOOL_NAME, 60000);
    expect(block.exists).toBe(true);
    expect(block.toolName).toBe(PLUGIN_MCP_TOOL_NAME);

    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "已安装并启用 完成后会话没有回到 idle",
      90000,
    );
  });
});
