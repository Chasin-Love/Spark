import type { ChainablePromiseElement } from "webdriverio";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  approveV4Permission,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  countUpstreamRequests,
  findFirstUpstreamRequestIndex,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
  type UpstreamRequestQuery,
} from "#e2e/helpers/conversation-session-network";

// How the main agent learns a run ended on its own (docs/dynamic-workflow/transcript-and-notifications.md, "Notifications",
// "The notification row", "What the model reads", "The completion card"): when the run ends while the main agent is idle,
// a notification wakes a round, the model reads `<task-notification>`, the timeline draws a workflow notification row, and a completion card grows at the tail of the replying round.
//
// case-local replay decides only the main model's choices; real Skill, workflow compile, approval, run engine, and notification minting and delivery go through the product chain.
// The script has zero agents and waits on a gate file with `world.run("node", ...)`: the case writes the gate file only after the main agent's round wraps up,
// so when the run ends is decided by the case, not by timing.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const NOTIFICATION_ROW = `div[data-testid^="chat-workflow-notification-row-"]`;
const COMPLETION_CARD = `[data-testid^="workflow-completion-card-"]`;
const OK_RUN = "E2E 通知完成工作流";
const FAIL_RUN = "E2E 通知出错工作流";
const BUSY_RUN = "E2E 通知忙碌工作流";
const SYSTEM_BANNER = "[SYSTEM NOTIFICATION - NOT USER INPUT]";

const notificationQuery = (marker: string): UpstreamRequestQuery => ({
  lastUserMessageIncludes: ["<task-notification>", marker],
});

describe("动态工作流 · run 结束的通知", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
    await Promise.all(["ok", "fail", "busy"].map((name) => rm(gatePath(name), { force: true })));
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWN-01 完成：闲着的主代理被唤起，读到 completed 载荷；通知行「工作流已完成」展开是 JSON 结果；回复尾部有完成卡", async function () {
    this.timeout(300000);
    const runId = await launchIdleRun(
      "ok",
      "E2E_DWN_OK_START 用工作流检查三个文件，放行后返回结论。",
    );

    await openGate("ok");
    await waitForUpstreamRequest(
      notificationQuery("E2E_DWN_OK_RESULT"),
      "完成通知没有唤起主代理",
      120000,
    );
    const payload = await readNotificationText(notificationQuery("E2E_DWN_OK_RESULT"));
    expect(payload).toContain(SYSTEM_BANNER);
    expect(payload).toContain(`<task-id>${runId}</task-id>`);
    expect(payload).toContain("<tool-use-id>toolu_dwn_ok_create</tool-use-id>");
    expect(payload).toContain("<status>completed</status>");
    expect(payload).not.toContain("<stop-reason>");
    expect(payload).toContain(`<description>${OK_RUN}</description>`);
    expect(payload).toContain(`<summary>Workflow "${OK_RUN}" completed.</summary>`);
    // `<result>` is the script's return value, not a fallback to the launch output.
    expect(payload).toMatch(/<result>[\s\S]*"verdict":\s*"E2E_DWN_OK_RESULT"[\s\S]*<\/result>/u);
    expect(payload).not.toContain("<error>");
    // The delivery guidance follows the block: conclusions are presented per deliverable.
    expect(payload.indexOf("</task-notification>")).toBeLessThan(
      payload.lastIndexOf("deliverable"),
    );

    await waitForV4AssistantMessageContaining("E2E_DWN_OK_DIGESTED", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知那一轮没有结束", 60000);

    const row = await waitForNotificationRow("工作流已完成", OK_RUN);
    expect(await row.$('[data-testid="workflow-notification-result"]').isExisting()).toBe(false);
    await row.$('[role="button"]').click();
    const result = await row.$('[data-testid="workflow-notification-result"]');
    await result.waitForDisplayed({ timeout: 10000 });
    // The JSON result is laid out with indentation inside the code block (not one verbatim line).
    await browser.waitUntil(
      async () => /"verdict":\s+"E2E_DWN_OK_RESULT"/u.test(await result.getText()),
      { timeout: 10000, timeoutMsg: "展开体没有画出 JSON 结果" },
    );
    expect(await result.getText()).toContain('"checked": 3');

    // The completion card appears only at the tail of the round that digested the completion notification, one per round.
    await expect($$(COMPLETION_CARD)).toBeElementsArrayOfSize(1);
    expect(await countUpstreamRequests(notificationQuery("E2E_DWN_OK_RESULT"))).toBe(1);

    // The expanded body ends with "查看实例详情" (view instance details): in a live session the host can open the side panel, and the projection recognizes this run's tool call id.
    await expectOpenRunLink(result, runId);
  });

  it("DWN-02 出错：载荷 status=errored 带 error 与 AmendWorkflow 指引；通知行「工作流出错」展开是错误面板；没有完成卡", async function () {
    this.timeout(300000);
    const runId = await launchIdleRun(
      "fail",
      "E2E_DWN_FAIL_START 用工作流读取清单，放行后按清单汇总。",
    );

    await openGate("fail");
    await waitForUpstreamRequest(
      notificationQuery("E2E_DWN_FAIL_BOOM"),
      "出错通知没有唤起主代理",
      120000,
    );
    const payload = await readNotificationText(notificationQuery("E2E_DWN_FAIL_BOOM"));
    expect(payload).toContain(SYSTEM_BANNER);
    expect(payload).toContain(`<task-id>${runId}</task-id>`);
    expect(payload).toContain("<status>errored</status>");
    expect(payload).toContain(
      `<summary>Workflow "${FAIL_RUN}" errored: the script failed.</summary>`,
    );
    expect(payload).toMatch(/<error>[\s\S]*E2E_DWN_FAIL_BOOM[\s\S]*<\/error>/u);
    // Guidance for an errored run: fix the script and submit with AmendWorkflow; ResumeWorkflowRun refuses an errored run.
    const guidance = payload.slice(payload.indexOf("</task-notification>"));
    expect(guidance).toContain(`AmendWorkflow (run_id="${runId}"`);
    // The run recorded the script file: the guidance names it, telling the model to edit in place and pass `path`, not paste the script again.
    expect(guidance).toMatch(/\.dwf\.ts\. Edit that file in place[\s\S]*path="/u);

    await waitForV4AssistantMessageContaining("E2E_DWN_FAIL_DIGESTED", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "出错通知那一轮没有结束", 60000);

    const row = await waitForNotificationRow("工作流出错", FAIL_RUN);
    await row.$('[role="button"]').click();
    await browser.waitUntil(async () => (await row.getText()).includes("E2E_DWN_FAIL_BOOM"), {
      timeout: 10000,
      timeoutMsg: "展开体没有画出错误",
    });
    // The error lives in the error panel, not the result body.
    expect(await row.$('[data-testid="workflow-notification-result"]').isExisting()).toBe(false);
    await expect(row.$('p[class*="border-destructive"]')).toHaveText(
      expect.stringContaining("E2E_DWN_FAIL_BOOM"),
    );

    // An errored run has no completion card: only DWN-01's one exists.
    await expect($$(COMPLETION_CARD)).toBeElementsArrayOfSize(1);
    expect(await countUpstreamRequests(notificationQuery("E2E_DWN_FAIL_BOOM"))).toBe(1);
  });

  it("DWN-03 主代理忙着时 run 结束：通知不另起并行请求，这一轮结束后恰好送达一次", async function () {
    this.timeout(300000);
    const runId = await launchIdleRun("busy", "E2E_DWN_BUSY_START 用工作流跑一个等放行的任务。");

    // The main agent starts a new round and the replay stops mid-stream: the main agent is busy.
    await sendV4Prompt("E2E_DWN_BUSY_HOLD 先回答我一个问题。");
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: ["E2E_DWN_BUSY_HOLD"] },
      "忙碌的那一轮没有发出请求",
      60000,
    );
    await waitForV4Pane((pane) => pane.canStop, "忙碌的那一轮没有进入运行态", 30000);

    // The run ends while it is busy.
    await openGate("busy");
    await browser.waitUntil(
      async () => (await runDigest(runId).getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "忙碌期间 run 没有结束" },
    );
    // The run has ended while this round is still stuck mid-stream: the notification did not start a parallel model request.
    expect((await getV4PaneSnapshot()).canStop).toBe(true);
    expect(await countUpstreamRequests(notificationQuery("E2E_DWN_BUSY_RESULT"))).toBe(0);

    const holdIndex = await findFirstUpstreamRequestIndex({
      lastUserMessageIncludes: ["E2E_DWN_BUSY_HOLD"],
    });
    await releaseControlledReplay("dwn-busy-hold");
    await waitForV4AssistantMessageContaining("E2E_DWN_BUSY_HELD", 60000);

    await waitForUpstreamRequest(
      notificationQuery("E2E_DWN_BUSY_RESULT"),
      "忙碌期间结束的 run 的通知没有送达",
      120000,
    );
    const notifiedIndex = await findFirstUpstreamRequestIndex(
      notificationQuery("E2E_DWN_BUSY_RESULT"),
    );
    expect(notifiedIndex).not.toBeNull();
    expect(notifiedIndex!).toBeGreaterThan(holdIndex!);
    const payload = await readNotificationText(notificationQuery("E2E_DWN_BUSY_RESULT"));
    expect(payload).toContain(`<task-id>${runId}</task-id>`);
    expect(payload).toContain("<status>completed</status>");
    expect(payload).toContain(`<summary>Workflow "${BUSY_RUN}" completed.</summary>`);

    await waitForV4AssistantMessageContaining("E2E_DWN_BUSY_DIGESTED", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "忙碌通知那一轮没有结束", 60000);
    await waitForNotificationRow("工作流已完成", BUSY_RUN);
    // Neither lost nor repeated: exactly once.
    expect(await countUpstreamRequests(notificationQuery("E2E_DWN_BUSY_RESULT"))).toBe(1);
  });
});

function gatePath(name: string) {
  return resolveE2ERuntimePath(`dwn-gate-${name}`);
}

/** Write the gate file: the script's `world.run("node", ...)` exits when it sees it, and the run ends. */
async function openGate(name: string) {
  const path = gatePath(name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "open\n");
}

/** Wait for "查看实例详情" (view instance details) in the expanded body; on timeout, carry the run card and projection state into the failure message, telling a timing issue from a missing join. */
async function expectOpenRunLink(body: ChainablePromiseElement, runId: string) {
  const appeared = await browser
    .waitUntil(async () => (await body.getText()).includes("查看实例详情"), { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  if (appeared) return;
  const digest = runDigest(runId);
  const digestExists = await digest.isExisting();
  const evidence = {
    bodyText: await body.getText(),
    digestExists,
    digestStatus: digestExists ? await digest.getAttribute("data-workflow-run-status") : null,
    digestOpenLinks: digestExists
      ? await digest.$$("button").map((button) => button.getText())
      : [],
  };
  throw new Error(`通知行展开体没有「查看实例详情」：${JSON.stringify(evidence)}`);
}

function runDigest(runId: string) {
  return $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
}

/**
 * Send the launch instruction, approve, wait for the launch round to wrap up, and return the new run's id; on return the main agent is idle and the run parked on the gate.
 * The launch round wraps up first, so the notification wakes its own round instead of being merged into the launch round.
 */
async function launchIdleRun(name: "ok" | "fail" | "busy", prompt: string) {
  const known = new Set(
    await browser.execute(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).map(
          (node) => node.getAttribute("data-workflow-run-id") ?? "",
        ),
      RUN_DIGEST,
    ),
  );
  await sendV4Prompt(prompt);
  await approveV4Permission();
  await browser.waitUntil(
    async () =>
      (await getLatestUpstreamToolResultByToolCallId(`toolu_dwn_${name}_create`))?.isError ===
      false,
    { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
  );
  await waitForV4AssistantMessageContaining(`E2E_DWN_${name.toUpperCase()}_STARTED`, 60000);
  await waitForV4Pane((pane) => !pane.canStop, "启动轮没有结束", 30000);

  let runId = "";
  await browser.waitUntil(
    async () => {
      const ids = await browser.execute(
        (selector) =>
          Array.from(document.querySelectorAll(selector))
            .filter((node) => node.getAttribute("data-workflow-run-status") === "running")
            .map((node) => node.getAttribute("data-workflow-run-id") ?? ""),
        RUN_DIGEST,
      );
      runId = ids.find((id) => id !== "" && !known.has(id)) ?? "";
      return runId !== "";
    },
    { timeout: 60000, timeoutMsg: "新 run 的卡没有进入 running" },
  );
  // The gate is not open yet: the main agent is idle, the run parked on world.run, no notification at all.
  expect(
    await countUpstreamRequests({ lastUserMessageIncludes: ["<task-notification>", runId] }),
  ).toBe(0);
  return runId;
}

/**
 * The text of the last user message in the woken round's request: the full notification text the model reads.
 * Field values in the block are XML-escaped (`"` → `&quot;`); the assertion compares what the model reads, so unescape entities first.
 */
async function readNotificationText(query: UpstreamRequestQuery): Promise<string> {
  const [evidence] = await getUpstreamRequestEvidence(query);
  const messages = (evidence?.requestJson as { messages?: unknown } | undefined)?.messages;
  if (!Array.isArray(messages)) return "";
  const last = [...messages]
    .reverse()
    .find((message) => (message as { role?: unknown } | null)?.role === "user") as
    | { content?: unknown }
    | undefined;
  const content = last?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((block) => (block as { text?: unknown } | null)?.text)
            .filter((value): value is string => typeof value === "string")
            .join("\n")
        : "";
  return text
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Find that notification row by kind word and run name (there are several in the same session). */
async function waitForNotificationRow(kindLabel: string, runName: string) {
  let found: WebdriverIO.Element | undefined;
  await browser.waitUntil(
    async () => {
      for (const row of await $$(NOTIFICATION_ROW)) {
        const text = await row.getText();
        if (text.includes(kindLabel) && text.includes(runName)) {
          found = row;
          return true;
        }
      }
      return false;
    },
    { timeout: 60000, timeoutMsg: `没有出现「${kindLabel} · ${runName}」通知行` },
  );
  return found!;
}
