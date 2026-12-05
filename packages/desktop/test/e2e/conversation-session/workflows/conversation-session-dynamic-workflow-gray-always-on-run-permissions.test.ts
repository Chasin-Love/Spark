import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  approveV4Permission,
  denyV4PermissionWithFeedback,
  getV4ConfigProjection,
  getV4PaneSnapshot,
  hasV4PermissionDialog,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Mode,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
} from "#e2e/helpers/conversation-session-network";

// Permissions inside a run (docs/dynamic-workflow/launch.md, "Permissions inside a run"): subagents run on the permission mode
// of the session that started the run; the mode is fixed when the run is created (recorded in run-launched's subagentPermissionMode), and later session mode changes do not affect
// an in-flight run. A subagent's question is sent with the parent session's id, the permission window drawn in the parent session, carrying a "子智能体 · <名字> (<siteId>@<序号>)" (subagent - <name> (<siteId>@<number>))
// source badge, and never offering "完全访问" (full access).
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay decides only model calls (main agent and subagents); real Skill, compile, confirmation window, run engine, permission judgment,
// Bash execution and completion notification go through the product chain. The session mode is set by the composer's mode selector, taking effect on the next send.
// The run for mode pinning waits on a gate file with `world.run("node", ...)`; the case writes the gate file only after the session changes mode, not by timing.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const DENY_FEEDBACK = "E2E_DWM_DENY_FEEDBACK 这次不要写文件";
const KEEP_GATE = "dwm-gate-keep";
const OUTPUT_FILES = ["dwm-ask.txt", "dwm-yolo.txt", "dwm-keep.txt", "dwm-keep-main.txt"];

interface SubagentAskSnapshot {
  parentSessionId: string | null;
  badgeText: string;
  badgeTitle: string;
  options: Array<{ kind: string; label: string }>;
  text: string;
}

describe("动态工作流 · run 里的权限询问", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
    await Promise.all(
      [KEEP_GATE, ...OUTPUT_FILES].map((name) => rm(resolveE2ERuntimePath(name), { force: true })),
    );
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWM-01 Build 会话起的 run：子代理的 Bash 在父会话弹出权限窗，带「子智能体 · 写手甲 (…@…)」徽标，不提供完全访问", async function () {
    this.timeout(240000);
    await useSessionMode("build");
    await sendV4Prompt("E2E_DWM_ASK_START 用工作流让一个子代理写文件。");
    await approveWorkflowWindow();
    const runId = await readLaunchedRunId("toolu_dwm_ask_create");

    const ask = await waitForSubagentAsk("E2E_DWM_ASK_OUTPUT");
    // The question goes through the parent session: the permission window is drawn in the pane of the session that started the run.
    expect(ask.parentSessionId).toBe((await getV4PaneSnapshot()).sessionId);
    expect(ask.badgeText).toMatch(/^子智能体 · 写手甲 \(\S+@\d+\)$/);
    expect(ask.badgeTitle).toContain("写手甲");
    // The same options as an ordinary subagent: allow / refuse, never offering full access.
    const kinds = ask.options.map((option) => option.kind);
    expect(kinds).toContain("allowOnce");
    expect(kinds).toContain("rejectOnce");
    for (const option of ask.options) {
      expect(option.label).not.toMatch(/完全访问|Full access/);
    }
    // Not answered yet: the command has not run, the run is waiting.
    await expect(readFile(resolveE2ERuntimePath("dwm-ask.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await runDigest(runId).getAttribute("data-workflow-run-status")).toBe("running");
  });

  it("DWM-02 拒绝：子代理下一次请求带着拒绝的工具结果（含反馈）继续，回答后 run 完成，文件没写", async function () {
    this.timeout(240000);
    expect(await denyV4PermissionWithFeedback(DENY_FEEDBACK)).toBe(true);

    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwm_ask_agent_bash")) !== null,
      { timeout: 60000, timeoutMsg: "子代理下一次请求没有带上 Bash 的工具结果" },
    );
    const denied = await getLatestUpstreamToolResultByToolCallId("toolu_dwm_ask_agent_bash");
    expect(denied?.isError).toBe(true);
    expect(denied?.content).toContain("E2E_DWM_DENY_FEEDBACK");
    expect(denied?.content).not.toContain("E2E_DWM_ASK_OUTPUT\n");

    // The subagent answers as usual, the run completes, the main agent is woken by the notification; the notification carries the subagent's answer.
    await waitForV4AssistantMessageContaining("E2E_DWM_ASK_DONE", 120000);
    const [notified] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["<task-notification>", "E2E_DWM_ASK_RESULT"],
    });
    expect(JSON.stringify(notified?.requestJson)).toContain("E2E_DWM_ASK_ANSWER");
    await waitForV4Pane((pane) => !pane.canStop, "通知那一轮没有结束", 60000);
    expect(await hasV4PermissionDialog()).toBe(false);
    await expect(readFile(resolveE2ERuntimePath("dwm-ask.txt"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("DWM-03 完全访问会话起的 run：确认窗照样出现；子代理的 Bash 不弹权限窗直接执行", async function () {
    this.timeout(240000);
    await useSessionMode("yolo");
    await sendV4Prompt("E2E_DWM_YOLO_START 用工作流让一个子代理写文件。");
    // CreateWorkflow declares alwaysAsk: it asks even under full access (launch.md, "Why the window always appears").
    await approveWorkflowWindow();
    await readLaunchedRunId("toolu_dwm_yolo_create");

    const result = await waitForToolResultWithoutAsk("toolu_dwm_yolo_agent_bash");
    expect(result.isError).toBe(false);
    expect(result.content).toContain("E2E_DWM_YOLO_OUTPUT");
    expect(await readFile(resolveE2ERuntimePath("dwm-yolo.txt"), "utf8")).toBe(
      "E2E_DWM_YOLO_OUTPUT\n",
    );
    await waitForV4AssistantMessageContaining("E2E_DWM_YOLO_DONE", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "通知那一轮没有结束", 60000);
  });

  it("DWM-04 run 保持建 run 时的模式：Build 起的 run 停在闸上时会话换成完全访问，子代理的 Bash 仍然询问，允许一次后写入", async function () {
    this.timeout(300000);
    await useSessionMode("build");
    await sendV4Prompt("E2E_DWM_KEEP_START 用工作流让一个子代理在放行后写文件。");
    await approveWorkflowWindow();
    const runId = await readLaunchedRunId("toolu_dwm_keep_create");
    await waitForV4AssistantMessageContaining("E2E_DWM_KEEP_STARTED", 60000);
    await waitForV4Pane((pane) => !pane.canStop, "启动轮没有结束", 30000);
    expect(await runDigest(runId).getAttribute("data-workflow-run-status")).toBe("running");
    // The gate is not open: the subagent has not started.
    expect(await countUpstreamRequests({ lastUserMessageIncludes: ["E2E_DWM_KEEP_TASK"] })).toBe(0);

    // Switch the session to full access and send a line: the main agent's own Bash this round asks nothing, proving the session is already in YOLO.
    await useSessionMode("yolo");
    await sendV4Prompt("E2E_DWM_KEEP_SWITCH 换成完全访问后跑一条命令。");
    const mainResult = await waitForToolResultWithoutAsk("toolu_dwm_keep_main_bash");
    expect(mainResult.isError).toBe(false);
    await waitForV4AssistantMessageContaining("E2E_DWM_KEEP_SWITCHED", 60000);
    await waitForV4Pane((pane) => !pane.canStop, "换模式那一轮没有结束", 30000);

    await openGate(KEEP_GATE);
    // The run recorded Build: the subagent still asks.
    const ask = await waitForSubagentAsk("E2E_DWM_KEEP_OUTPUT");
    expect(ask.badgeText).toMatch(/^子智能体 · 写手丙 \(\S+@\d+\)$/);
    expect(ask.options.map((option) => option.label).join("|")).not.toMatch(/完全访问|Full access/);
    expect(await approveV4Permission()).toBe(true);

    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwm_keep_agent_bash")) !== null,
      { timeout: 60000, timeoutMsg: "子代理下一次请求没有带上 Bash 的工具结果" },
    );
    const allowed = await getLatestUpstreamToolResultByToolCallId("toolu_dwm_keep_agent_bash");
    expect(allowed?.isError).toBe(false);
    expect(allowed?.content).toContain("E2E_DWM_KEEP_OUTPUT");
    expect(await readFile(resolveE2ERuntimePath("dwm-keep.txt"), "utf8")).toBe(
      "E2E_DWM_KEEP_OUTPUT\n",
    );
    await waitForV4AssistantMessageContaining("E2E_DWM_KEEP_DONE", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "通知那一轮没有结束", 60000);
  });
});

function runDigest(runId: string) {
  return $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
}

/** Switch mode in the composer selector; it only changes the draft, and the mode reaches the session on the next send. */
async function useSessionMode(mode: "build" | "yolo") {
  await switchV4Mode(mode);
  await browser.waitUntil(async () => (await getV4ConfigProjection()).mode === mode, {
    timeout: 30000,
    timeoutMsg: `composer 没有切到 mode=${mode}`,
  });
}

/**
 * Approve only the workflow confirmation window. The generic approveV4Permission clicks the first item again while a window is still open,
 * which would misapprove the subagent's question when it pops right after; here only the window carrying the workflow block counts.
 */
async function approveWorkflowWindow() {
  const clickAllow = () =>
    browser.execute(() => {
      const block = document.querySelector('[data-workflow-permission-block="true"]');
      const dock = block?.closest<HTMLElement>('[data-v4-composer-dock="true"]');
      const option = dock?.querySelector<HTMLButtonElement>(
        'button[role="option"][data-permission-option-kind="allowOnce"]',
      );
      option?.click();
      return Boolean(option);
    });
  await browser.waitUntil(clickAllow, { timeout: 60000, timeoutMsg: "工作流确认窗没有出现" });
  await browser.waitUntil(
    async () => {
      const open = await browser.execute(() =>
        Boolean(document.querySelector('[data-workflow-permission-block="true"]')),
      );
      if (open) await clickAllow();
      return !open;
    },
    { timeout: 15000, timeoutMsg: "工作流确认窗批准后没有关闭" },
  );
}

/** CreateWorkflow's tool result carries the new run's id. */
async function readLaunchedRunId(toolCallId: string) {
  await browser.waitUntil(
    async () => (await getLatestUpstreamToolResultByToolCallId(toolCallId))?.isError === false,
    { timeout: 60000, timeoutMsg: `${toolCallId} 未执行成功` },
  );
  const result = await getLatestUpstreamToolResultByToolCallId(toolCallId);
  const launched = /started in the background with ID: (\S+?)\./.exec(result?.content ?? "");
  expect(launched).not.toBeNull();
  return launched![1]!;
}

/** Wait for the permission window carrying the subagent source badge and naming this command to appear in the parent session. */
async function waitForSubagentAsk(commandMarker: string): Promise<SubagentAskSnapshot> {
  let latest: SubagentAskSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readSubagentAsk();
      return Boolean(latest?.badgeText && latest.text.includes(commandMarker));
    },
    {
      timeout: 90000,
      timeoutMsg: `父会话没有出现子代理的权限窗; latest=${JSON.stringify(latest)}`,
    },
  );
  return latest!;
}

function readSubagentAsk(): Promise<SubagentAskSnapshot | null> {
  return browser.execute(() => {
    const normalize = (value: string | null | undefined) => (value ?? "").replace(/ /g, " ").trim();
    const listbox = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).find(
      (element) =>
        ["Permission required", "需要权限"].includes(normalize(element.getAttribute("aria-label"))),
    );
    const dock = listbox?.closest<HTMLElement>('[data-v4-composer-dock="true"]');
    const badge = dock?.querySelector<HTMLElement>('[data-interaction-origin-badge="subagent"]');
    if (!listbox || !dock || !badge) return null;
    return {
      parentSessionId:
        dock
          .closest<HTMLElement>('[data-testid^="v4-session-pane-"]')
          ?.getAttribute("data-session-id") ?? null,
      // The badge is truncated by width; the full text lives in the DOM and the tooltip.
      badgeText: normalize(badge.textContent),
      badgeTitle: normalize(badge.getAttribute("title")),
      options: Array.from(listbox.querySelectorAll<HTMLElement>('button[role="option"]')).map(
        (option) => ({
          kind: option.getAttribute("data-permission-option-kind") ?? "",
          label: normalize(
            `${option.getAttribute("aria-label") ?? ""} ${option.textContent ?? ""}`,
          ),
        }),
      ),
      text: normalize(dock.textContent),
    };
  });
}

/** Wait for a Bash tool result to enter the next request; fail the moment any permission window appears along the way (nothing should ask here). */
async function waitForToolResultWithoutAsk(toolCallId: string) {
  let asked = false;
  await browser.waitUntil(
    async () => {
      if (await hasV4PermissionDialog()) {
        asked = true;
        return true;
      }
      return (await getLatestUpstreamToolResultByToolCallId(toolCallId)) !== null;
    },
    { timeout: 90000, timeoutMsg: `${toolCallId} 的工具结果没有出现` },
  );
  if (asked) {
    throw new Error(
      `${toolCallId} 弹出了权限窗：完全访问下不该询问; ask=${JSON.stringify(await readSubagentAsk())}`,
    );
  }
  return (await getLatestUpstreamToolResultByToolCallId(toolCallId))!;
}

/** Write the gate file: the script's `world.run("node", ...)` exits when it sees it, and the run proceeds to the subagent. */
async function openGate(name: string) {
  const path = resolveE2ERuntimePath(name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "open\n");
}
