// AAB01-AAB02 subagents always run in background toggle (docs/conversation-session-case-catalog.md, "subagents always run in background").
// Spec in apps/spark-cli/docs/design/v2/tool/07-subagent.md, "Spark current implementation".
// The toggle defaults to on and is read only when the runtime is created; wdio.conf.ts writes it off for other cases, this case does not write it, keeping the product default.
// wdio decides whether to write per worker, so this case must own a worker exclusively: grouped with other specs they would run with it on and the replay would not match.
// Assert against the upstream request body and the Composer's background work count. Do not read the Agent card's background block: in the V4 timeline, when an Agent has child sessions,
// clicking the card opens the child session on the right instead of expanding inline (ConversationAgentToolCallRow's agentSummaryAction).
import {
  TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, readSettings } from "#e2e/helpers/desktop-app";
import { getUpstreamRequestEvidence } from "#e2e/helpers/conversation-session-network";
import {
  getV4ComposerBackgroundWorkCounts,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

type Block = Record<string, unknown> & { type?: string };
type Message = { role: string; content: unknown };
type Tool = { name?: string; description?: string; input_schema?: { properties?: object } };
type Request = { messages: Message[]; tools?: Tool[] };

const LAUNCH = "Async agent launched successfully.";
const ALWAYS_BACKGROUND_LINE =
  "- Subagents run in the background; you'll be notified when one completes.";
const OPTIONAL_BACKGROUND_LINE = "`run_in_background: true` runs the agent asynchronously";
const A_AGENTS = ["toolu_aab_a_plain", "toolu_aab_a_legacy"] as const;
const B_AGENT = "toolu_aab_b_plain";

describe("AAB 子智能体总在后台运行开关", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("AAB01–AAB02：缺省开启时都在后台启动；关闭后新任务回到可选前台，运行中的任务不变", async function () {
    this.timeout(600_000);
    await prepareV4ConversationE2E();

    // AAB01: wdio does not write this key; on app start the default true is written back to setting.json, so only assert it is not off.
    expect((await readSettings()).agentAlwaysBackgroundEnabled).not.toBe(false);
    await openSettings();
    expect(await readSwitch()).toBe(true);
    await closeSettings();

    // One call has no run_in_background, the other carries a legacy false; both start in background, and A's starting turn ends first.
    await sendV4Prompt("E2E_AAB_A1 Launch two helpers.");
    // When the start receipt returns the background tasks are already registered, and the Composer shows two background subagents. Placed before waiting for the wrap-up text: the subagent's
    // fixture delays (8 / 10 seconds) count from when the request arrives; checking only after the parent session's wrap-up turn would eat part of the usable window.
    await browser.waitUntil(
      async () => (await getV4ComposerBackgroundWorkCounts())?.subagentCount === 2,
      { timeout: 15_000, timeoutMsg: "Composer 没有显示两个运行中的后台子代理" },
    );
    await waitForV4TimelineContaining("AAB_A_LAUNCHED", 120_000);
    const [a1, a2] = await requestsByFixture(["aab-a1", "aab-a2"]);
    expect(agentSchemaKeys(a1!)).not.toContain("run_in_background");
    expect(agentTool(a1!).description).toContain(ALWAYS_BACKGROUND_LINE);
    expect(agentTool(a1!).description).not.toContain(OPTIONAL_BACKGROUND_LINE);
    for (const toolCallId of A_AGENTS) {
      expect(toolResultText(a2!, toolCallId).startsWith(LAUNCH)).toBe(true);
    }

    // After the subagents finish, the notifications start a new parent turn; the two notifications may arrive in two turns or merge into one.
    await browser.waitUntil(
      async () => {
        const text = (await recordsByFixture("aab-a-notify")).map(lastUserText).join("\n");
        return A_AGENTS.every((id) => text.includes(`<tool-use-id>${id}</tool-use-id>`));
      },
      { timeout: 120_000, timeoutMsg: "两个后台 Agent 没有都送回 <task-notification>" },
    );
    const taskA = await idleSessionId("A 的通知轮没有结束");

    // AAB02: turn the toggle off, no restart. The running A stays on; the B created afterwards returns to optional run_in_background.
    await openSettings();
    await setSwitch(false);
    await closeSettings(taskA);
    await sendV4Prompt("E2E_AAB_A3 Say done.");
    await waitForV4TimelineContaining("AAB_A3_DONE", 120_000);
    await idleSessionId("A 的第二轮没有结束");
    const [a3] = await requestsByFixture(["aab-a3"]);
    expect(agentSchemaKeys(a3!)).not.toContain("run_in_background");

    // The draft must be created after the toggle is turned off, or it will not read the off state.
    await prepareV4ConversationE2E({ skipProvider: true });
    await sendV4Prompt("E2E_AAB_B1 Run one helper.");
    await waitForV4TimelineContaining("AAB_B_DONE", 120_000);
    await idleSessionId("B 第一轮没有结束");
    const [b1, b2] = await requestsByFixture(["aab-b1", "aab-b2"]);
    expect(agentSchemaKeys(b1!)).toContain("run_in_background");
    expect(agentTool(b1!).description).toContain(OPTIONAL_BACKGROUND_LINE);
    expect(agentTool(b1!).description).not.toContain(ALWAYS_BACKGROUND_LINE);
    const foregroundResult = toolResultText(b2!, B_AGENT);
    expect(foregroundResult).toContain("E2E_AAB_CHILD_B_DONE");
    expect(foregroundResult).not.toContain(LAUNCH);
    // The foreground subagent already finished this turn; B left no running background work.
    expect(await getV4ComposerBackgroundWorkCounts()).toBeNull();
  });
});

async function idleSessionId(timeoutMsg: string): Promise<string> {
  const snapshot = await waitForV4Pane(
    (current) => Boolean(current.sessionId && current.sessionId !== "draft") && !current.canStop,
    timeoutMsg,
    120_000,
  );
  return snapshot.sessionId!;
}

async function openSettings() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15_000,
    timeoutMsg: "没有找到设置入口按钮",
  });
  await browser.waitUntil(
    async () =>
      browser.execute(
        (pageTestId) => Boolean(document.querySelector(`[data-testid="${pageTestId}"]`)),
        TID_SETTINGS_PAGE,
      ),
    { timeout: 15_000, timeoutMsg: "设置页没有打开" },
  );
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "agentBehavior"), {
    timeout: 15_000,
    timeoutMsg: "设置页没有行为与工具分区入口",
  });
  await browser.waitUntil(async () => (await readSwitch()) !== null, {
    timeout: 15_000,
    timeoutMsg: "行为与工具设置没有子智能体后台开关",
  });
}

async function closeSettings(expectedSessionId?: string) {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15_000,
    timeoutMsg: "设置页返回按钮没有出现",
  });
  await waitForV4Pane(
    (snapshot) =>
      expectedSessionId ? snapshot.sessionId === expectedSessionId : snapshot.sessionId !== null,
    expectedSessionId ? `返回工作区后没有恢复 Session ${expectedSessionId}` : "返回工作区失败",
    30_000,
  );
}

async function setSwitch(enabled: boolean) {
  if ((await readSwitch()) !== enabled) {
    await clickTestIdByDom(TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH, {
      timeout: 15_000,
      timeoutMsg: "子智能体后台开关不可点击",
    });
  }
  await browser.waitUntil(
    async () =>
      (await readSwitch()) === enabled &&
      (await readSettings()).agentAlwaysBackgroundEnabled === enabled,
    { timeout: 15_000, timeoutMsg: `子智能体后台设置没有保存为 ${String(enabled)}` },
  );
}

function readSwitch(): Promise<boolean | null> {
  return browser.execute((switchTestId) => {
    const control = document.querySelector<HTMLElement>(`[data-testid="${switchTestId}"]`);
    if (!control) return null;
    return (
      control.getAttribute("aria-checked") === "true" ||
      control.getAttribute("data-state") === "checked"
    );
  }, TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH);
}

async function recordsByFixture(fixtureId: string): Promise<Request[]> {
  const records = await getUpstreamRequestEvidence({});
  return records
    .filter((record) => record.fixtureId === fixtureId)
    .map((record) => record.requestJson as Request);
}

/** Get the upstream request by fixture id; take the first match per fixture. */
async function requestsByFixture(ids: string[]): Promise<Request[]> {
  const records = await getUpstreamRequestEvidence({});
  return ids.map((fixtureId) => {
    const request = records.find((item) => item.fixtureId === fixtureId)?.requestJson as
      | Request
      | undefined;
    if (!request || !Array.isArray(request.messages)) throw new Error(`${fixtureId} 没有上游请求`);
    return request;
  });
}

function agentTool(request: Request): Tool {
  const tool = request.tools?.find((item) => item.name === "Agent");
  if (!tool) throw new Error("请求的 tools 里没有 Agent");
  return tool;
}

function agentSchemaKeys(request: Request): string[] {
  return Object.keys(agentTool(request).input_schema?.properties ?? {});
}

function toolResultText(request: Request, toolUseId: string): string {
  for (const message of request.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as Block[]) {
      if (block.type === "tool_result" && block.tool_use_id === toolUseId) {
        return blocksText(block.content);
      }
    }
  }
  throw new Error(`请求里没有 ${toolUseId} 的 tool_result`);
}

function lastUserText(request: Request): string {
  const last = request.messages.findLast((message) => message.role === "user");
  return last ? blocksText(last.content) : "";
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Block[])
    .map((block) =>
      block.type === "tool_result" ? blocksText(block.content) : String(block.text ?? ""),
    )
    .join("");
}
