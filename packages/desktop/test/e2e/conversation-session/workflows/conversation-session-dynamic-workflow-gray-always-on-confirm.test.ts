import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { readDynamicWorkflowGrayMockStatus } from "#e2e/helpers/dynamic-workflow-gray";
import {
  hasV4PermissionDialog,
  prepareV4ConversationE2E,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4PermissionDialogInComposerDock,
} from "#e2e/helpers/v4-conversation";
import {
  countUpstreamRequests,
  countUpstreamRequestsContaining,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  type UpstreamToolResultSnapshot,
} from "#e2e/helpers/conversation-session-network";

// The CreateWorkflow confirmation window's options (docs/dynamic-workflow/launch.md, "The confirmation window": The options,
// Adjusting the settings in the window, Refine, Always allow in this session; appearance in
// docs/dynamic-workflow/presentation.md「The confirmation window」）。
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay pins only the model's Skill / CreateWorkflow choices and wrap-up text; real Skill loading, script compile,
// confirmation window, answers, session authorization, settings adjustment, run launch and completion notifications all go through the product chain. The script never calls agent(),
// so the released run produces no subagent requests. Each it opens a new session: session authorization lives only in its own session.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const WORKFLOW_BLOCK = '[data-workflow-permission-block="true"]';
const REFINE_INPUT = 'textarea[data-permission-feedback-option="workflowRefine"]';
const RUN_LINE = '[data-workflow-run-line="true"]';

type OptionKind = "allowOnce" | "allowAlways" | "rejectOnce";

interface WindowOption {
  kind: string | null;
  label: string | null;
  text: string;
}

/** Wait for the confirmation window to enter the composer dock, drawn for this exact call (recognized by workflow name). */
async function waitForWorkflowWindow(name: string) {
  await waitForV4PermissionDialogInComposerDock(120000);
  await browser.waitUntil(
    async () =>
      browser.execute(
        (selector: string, expected: string) =>
          document.querySelector<HTMLElement>(selector)?.innerText.includes(expected) ?? false,
        WORKFLOW_BLOCK,
        name,
      ),
    { timeout: 30000, timeoutMsg: `确认窗没有画出工作流 ${name}` },
  );
}

function readWindowOptions(): Promise<WindowOption[]> {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        '[data-v4-composer-dock="true"] [role="listbox"] button[role="option"]',
      ),
    ).map((button) => ({
      kind: button.getAttribute("data-permission-option-kind"),
      label: button.getAttribute("aria-label"),
      text: button.innerText.replace(/\s+/g, " ").trim(),
    })),
  );
}

/**
 * Click one of the options: when unselected the first click only selects, a second click answers (PermissionDialog click semantics),
 * so click until the window closes.
 */
async function answerWorkflowWindow(kind: OptionKind) {
  const clickOption = () =>
    browser.execute((optionKind: string) => {
      const option = document.querySelector<HTMLButtonElement>(
        `[data-v4-composer-dock="true"] [role="listbox"] button[role="option"][data-permission-option-kind="${optionKind}"]`,
      );
      option?.click();
      return Boolean(option);
    }, kind);
  expect(await clickOption()).toBe(true);
  await browser.waitUntil(
    async () => {
      if (!(await hasV4PermissionDialog())) return true;
      await clickOption();
      return false;
    },
    { timeout: 15000, timeoutMsg: `选了 ${kind} 后确认窗没有关闭` },
  );
}

async function waitForToolResult(toolCallId: string): Promise<UpstreamToolResultSnapshot> {
  let result: UpstreamToolResultSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      result = await getLatestUpstreamToolResultByToolCallId(toolCallId);
      return result !== null;
    },
    { timeout: 60000, timeoutMsg: `${toolCallId} 的工具结果没有回到模型请求里` },
  );
  return result as unknown as UpstreamToolResultSnapshot;
}

async function waitForTurnIdle(timeoutMsg: string) {
  await waitForV4Pane((pane) => !pane.canStop, timeoutMsg, 60000);
}

/** Only after the released run finishes, the main agent reads its <task-notification> and finishes replying does the session return to idle. */
async function waitForRunNotificationConsumed(runName: string) {
  await browser.waitUntil(
    async () =>
      (await countUpstreamRequests({
        lastUserMessageIncludes: ["<task-notification>", runName],
      })) > 0,
    { timeout: 120000, timeoutMsg: `${runName} 的完成通知没有送到主代理` },
  );
  await waitForTurnIdle(`${runName} 的完成通知那一轮没有结束`);
}

describe("动态工作流 · CreateWorkflow 确认窗的选项", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWC-01 窗的形状与拒绝：三个选项加修改行；拒绝不带修改行草稿、不起 run，模型被告知未获批准，turn 收口", async function () {
    this.timeout(240000);
    expect((await readDynamicWorkflowGrayMockStatus()).scenario).toBe("alwaysOn");

    await startNewV4Draft();
    await sendV4Prompt("E2E_DWC_DENY 用工作流检查一下仓库");
    await waitForWorkflowWindow("E2E_DWC_DENY_RUN");

    // Header question; two run settings (always drawn when the agent backfilled adjustable_settings).
    const block = await $(WORKFLOW_BLOCK);
    expect(await block.getText()).toContain("运行此工作流？");
    await expect(block.$('[data-testid="workflow-permission-settings-model"]')).toBeExisting();
    await expect(block.$('[data-testid="workflow-permission-settings-bound"]')).toBeExisting();

    // Options: allow / always allow in this session / refuse; the 4th item is Refine's modify row, not in the button list.
    const options = await readWindowOptions();
    expect(options.map((option) => option.kind)).toEqual([
      "allowOnce",
      "allowAlways",
      "rejectOnce",
    ]);
    expect(options.map((option) => option.label)).toEqual(["允许", "本会话内始终允许", "拒绝"]);
    expect(options[0]?.text).toContain("仅允许这一次");
    expect(options[1]?.text).toContain("本会话内运行工作流不再询问");
    const refineInput = await $(REFINE_INPUT);
    await expect(refineInput).toBeDisplayed();
    expect(await refineInput.getAttribute("aria-label")).toBe("提出修改");
    expect(await refineInput.getAttribute("placeholder")).toBe("描述这个工作流应该怎么改…");

    // Leave a draft in the modify row, then click refuse: the draft belongs to Refine, and a plain refuse is a plain refuse.
    const draft = "E2E_DWC_DENY_DRAFT 这段草稿不应发给模型";
    await refineInput.setValue(draft);
    await answerWorkflowWindow("rejectOnce");

    const result = await waitForToolResult("toolu_dwc_deny_create");
    expect(result.isError).toBe(true);
    // A plain refuse follows the standard permission refusal copy, not Refine's "未获批准" (not approved) + the following user message.
    expect(result.content).toContain("The tool use was rejected");
    expect(result.content).not.toContain("The workflow run was not approved by the user.");
    expect(result.content).not.toContain("E2E_DWC_DENY_DRAFT");
    await waitForV4AssistantMessageContaining("E2E_DWC_DENY_DONE", 60000);
    await waitForTurnIdle("拒绝后 turn 没有收口");
    expect(await countUpstreamRequestsContaining("E2E_DWC_DENY_DRAFT")).toBe(0);

    // No run: neither the card nor the sidebar running row appears.
    expect(await $(RUN_DIGEST).isExisting()).toBe(false);
    expect(await $(RUN_LINE).isExisting()).toBe(false);
  });

  it("DWC-02 Refine：修改意见作为真实用户消息排在工具结果之后发给模型，不起 run；模型重提后窗再次出现", async function () {
    this.timeout(240000);
    await startNewV4Draft();
    await sendV4Prompt("E2E_DWC_REFINE_START 用工作流检查一下仓库");
    await waitForWorkflowWindow("E2E_DWC_REFINE_RUN_1");

    const feedback = "E2E_DWC_REFINE_FEEDBACK 拆成两个阶段再跑";
    const refineInput = await $(REFINE_INPUT);
    await refineInput.click();
    await refineInput.setValue(feedback);
    // Pressing Enter in the modify row submits the modification request.
    await browser.keys("Enter");
    await browser.waitUntil(
      async () =>
        browser.execute(
          (selector: string, expected: string) =>
            !document.querySelector<HTMLElement>(selector)?.innerText.includes(expected),
          WORKFLOW_BLOCK,
          "E2E_DWC_REFINE_RUN_1",
        ),
      { timeout: 15000, timeoutMsg: "提交修改意见后第一个确认窗没有关闭" },
    );

    // Tool result: run not approved; the modification request becomes a user message, placed after the tool_result.
    const result = await waitForToolResult("toolu_dwc_refine_create_1");
    expect(result.isError).toBe(true);
    expect(result.content).toContain("The workflow run was not approved by the user.");
    expect(result.content).not.toContain("E2E_DWC_REFINE_FEEDBACK");
    const [revised] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_DWC_REFINE_FEEDBACK"],
    });
    expect(revised).toBeDefined();
    const body = JSON.stringify(revised!.requestJson);
    const toolResultAt = body.indexOf('"tool_use_id":"toolu_dwc_refine_create_1"');
    expect(toolResultAt).toBeGreaterThanOrEqual(0);
    expect(body.indexOf("E2E_DWC_REFINE_FEEDBACK")).toBeGreaterThan(toolResultAt);

    // The model amends and resubmits: the new window draws the amended name; press number key 3 to refuse directly.
    await waitForWorkflowWindow("E2E_DWC_REFINE_RUN_2");
    await browser.waitUntil(
      async () =>
        browser.execute(
          () => document.activeElement?.getAttribute("data-permission-option-kind") === "allowOnce",
        ),
      { timeout: 5000, timeoutMsg: "修订后的确认窗打开后焦点不在第一个选项上" },
    );
    await browser.keys("3");
    await browser.waitUntil(async () => !(await hasV4PermissionDialog()), {
      timeout: 15000,
      timeoutMsg: "数字键 3 没有直接拒绝",
    });
    expect((await waitForToolResult("toolu_dwc_refine_create_2")).isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_DWC_REFINE_DONE", 60000);
    await waitForTurnIdle("修订窗被拒绝后 turn 没有收口");

    expect(await $(RUN_DIGEST).isExisting()).toBe(false);
    expect(await $(RUN_LINE).isExisting()).toBe(false);
  });

  it("DWC-03 本会话内始终允许：同一会话下一次 CreateWorkflow 不再弹窗直接起 run；新会话再次弹窗", async function () {
    this.timeout(360000);
    await startNewV4Draft();
    await sendV4Prompt("E2E_DWC_SESSION_FIRST 用工作流检查一下仓库");
    await waitForWorkflowWindow("E2E_DWC_SESSION_RUN_1");
    await answerWorkflowWindow("allowAlways");

    expect((await waitForToolResult("toolu_dwc_session_create_1")).isError).toBe(false);
    await $(RUN_DIGEST).waitForDisplayed({ timeout: 120000 });
    await waitForRunNotificationConsumed("E2E_DWC_SESSION_RUN_1");

    // Install the observer before the second call: record if the confirmation window appears even once.
    await browser.execute(() => {
      const probe = window as Window & { __dwcPermissionSeen?: boolean };
      probe.__dwcPermissionSeen = false;
      const seen = () =>
        Array.from(document.querySelectorAll('[role="listbox"]')).some((element) =>
          ["Permission required", "需要权限"].includes(element.getAttribute("aria-label") ?? ""),
        );
      const observer = new MutationObserver(() => {
        if (seen()) {
          probe.__dwcPermissionSeen = true;
          observer.disconnect();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    await sendV4Prompt("E2E_DWC_SESSION_AGAIN 再用工作流检查一遍");
    expect((await waitForToolResult("toolu_dwc_session_create_2")).isError).toBe(false);
    await browser.waitUntil(async () => (await $$(RUN_DIGEST).length) >= 2, {
      timeout: 120000,
      timeoutMsg: "会话授权后的第二次 CreateWorkflow 没有起 run",
    });
    await waitForRunNotificationConsumed("E2E_DWC_SESSION_RUN_2");
    expect(
      await browser.execute(
        () => (window as Window & { __dwcPermissionSeen?: boolean }).__dwcPermissionSeen,
      ),
    ).toBe(false);

    // The authorization belongs only to that session: a new session's CreateWorkflow pops the window as usual. Refuse the wrap-up.
    await startNewV4Draft();
    await sendV4Prompt("E2E_DWC_SESSION_NEW 换个会话再用工作流检查");
    await waitForWorkflowWindow("E2E_DWC_SESSION_RUN_NEW");
    await answerWorkflowWindow("rejectOnce");
    expect((await waitForToolResult("toolu_dwc_session_new_create")).isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_DWC_SESSION_NEW_DONE", 60000);
  });

  it("DWC-04 在窗里调高并发上限：选项描述改说「按调整后的设置运行」，放行后 run 按新上限启动并告诉模型", async function () {
    this.timeout(240000);
    await startNewV4Draft();
    await sendV4Prompt("E2E_DWC_ADJUST 用工作流检查一下仓库");
    await waitForWorkflowWindow("E2E_DWC_ADJUST_RUN");

    // The call did not set max_concurrency: the stepper starts from the default concurrency, its tail reading "= 默认" (= default).
    const bound = await $('[data-testid="workflow-permission-settings-bound"]');
    const value = await bound.$('[data-testid="workflow-permission-settings-bound-value"]');
    const initial = Number.parseInt(await value.getValue(), 10);
    expect(Number.isFinite(initial)).toBe(true);
    expect(await bound.getAttribute("data-changed")).toBeNull();
    expect(
      await bound.$('[data-testid="workflow-permission-settings-bound-tail"]').getText(),
    ).toContain("= 默认");

    await bound.$('[data-testid="workflow-permission-settings-bound-increase"]').click();
    const adjusted = initial + 1;
    await browser.waitUntil(async () => (await value.getValue()) === String(adjusted), {
      timeout: 5000,
      timeoutMsg: "并发步进器没有加一",
    });
    expect(await bound.getAttribute("data-changed")).toBe("true");
    expect(
      await bound.$('[data-testid="workflow-permission-settings-bound-tail"]').getText(),
    ).toContain(`默认 ${initial}`);
    expect(
      await bound.$('[data-testid="workflow-permission-settings-bound-was"]').getText(),
    ).toContain(`原为 ${initial}`);

    // After the settings change, the first two options change descriptions.
    const options = await readWindowOptions();
    expect(options[0]?.text).toContain("按调整后的设置运行一次");
    expect(options[1]?.text).toContain(
      "本次按调整后的设置运行；之后的工作流不再询问，各用各的设置",
    );

    await answerWorkflowWindow("allowOnce");
    const result = await waitForToolResult("toolu_dwc_adjust_create");
    expect(result.isError).toBe(false);
    expect(result.content).toContain(
      "Before approving, the user adjusted the settings in the confirmation window:",
    );
    expect(result.content).toContain(
      `at most ${adjusted} subagents run at once (the default is ${initial})`,
    );
    // The model was not told the model changed: it only says the half that changed.
    expect(result.content).not.toContain("back on the session model");
    await $(RUN_DIGEST).waitForDisplayed({ timeout: 120000 });
    await waitForRunNotificationConsumed("E2E_DWC_ADJUST_RUN");
  });
});
