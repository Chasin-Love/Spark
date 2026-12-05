import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { TID_CHAT_TOOL_CALL_BLOCK, testId } from "@spark/shared/test-ids";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
  type UpstreamRequestQuery,
} from "#e2e/helpers/conversation-session-network";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";

// Subagent escalation questions (docs/dynamic-workflow/authoring.md, `escalate` and "When a subagent escalates",
// docs/dynamic-workflow/transcript-and-notifications.md「Notifications」「The notification row」
// "The escalation row's live state", "What the model reads", and docs/dynamic-workflow/presentation.md's
// question chip and side panel "Pending questions"): the subagent calls `escalate` and parks, the idle main agent is woken once by the notification;
// the main agent answers with ResolveWorkflowQuestion, the subagent continues with the answer, and the run runs to completion.
//
// case-local replay decides only model calls; real Skill, workflow compile, approval, run engine, escalation Q&A parking and resuming,
// and notification minting and delivery go through the product chain. The script first waits on a gate file with `world.run("node", ...)`: the case writes the gate file only after the launch round wraps up,
// so the escalation notification wakes its own round. The answer instruction is sent only after the waiting-state checks complete, so the waiting state is not snatched by an auto-answer.
//
// The idle reminder (`workflowBlocked`) is not in this file: it requires the session idle for a full 15 minutes (WORKFLOW_BLOCKED_REMINDER_DELAYS_MS,
// no injectable clock), and a case cannot wait that kind of wall-clock duration.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const NOTIFICATION_ROW = `div[data-testid^="chat-workflow-notification-row-"]`;
const RUN_NAME = "E2E 提问工作流";
const ASKER = "核对员";
const QUESTION = "E2E_DWQ_QUESTION 仓库里有两份发布清单，应该按哪一份核对？";
const CONTEXT =
  "E2E_DWQ_CONTEXT release-a.md 和 release-b.md 的版本号互相矛盾，我无法判断哪份是最新的。";
const ANSWER = "E2E_DWQ_ANSWER 按 release-b.md 核对，它是最新的一份。";
const SYSTEM_BANNER = "[SYSTEM NOTIFICATION - NOT USER INPUT]";
const SUBAGENT_MARKER = "You are a subagent inside a dynamic workflow run";
const ESCALATION_QUERY: UpstreamRequestQuery = {
  lastUserMessageIncludes: ["<workflow-escalation>"],
};

let runId = "";
let qid = "";

describe("动态工作流 · 子代理升级问题", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
    await rm(gatePath(), { force: true });
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWQ-01 子代理提问：闲着的主代理被唤起恰好一次并读到问题；通知行「子代理正在等待回答」，卡上「1 个待答问题」，侧板问题挂在提问者下面", async function () {
    this.timeout(300000);
    runId = await launchIdleRun();

    await openGate();
    await waitForUpstreamRequest(ESCALATION_QUERY, "升级通知没有唤起主代理", 120000);
    const payload = await readNotificationText(ESCALATION_QUERY);
    expect(payload).toContain(SYSTEM_BANNER);
    expect(payload).toContain(`<run-id>${runId}</run-id>`);
    expect(payload).toContain(`<run>${RUN_NAME}</run>`);
    expect(payload).toContain(`<subagent>${ASKER}</subagent>`);
    expect(payload).toContain(`<question>${QUESTION}</question>`);
    expect(payload).toContain(`<context>${CONTEXT}</context>`);
    qid = /<question-id>(dwfq-[^<]+)<\/question-id>/u.exec(payload)?.[1] ?? "";
    expect(qid).not.toBe("");
    // The next step names the answering tool and question id verbatim; only this one subagent parks, no timeout.
    const guidance = payload.slice(payload.indexOf("</workflow-escalation>"));
    expect(guidance).toContain(`call ResolveWorkflowQuestion with question_id="${qid}"`);
    expect(guidance).toContain("only the subagent that asked is parked");

    await waitForV4AssistantMessageContaining("E2E_DWQ_SEEN", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "升级通知那一轮没有结束", 60000);

    // Notification row: the question-mark icon row, its kind word flipping with the projection's pending-question liveness, the main text being the question itself.
    const row = await waitForEscalationRow("子代理正在等待回答");
    await row.$('[role="button"]').click();
    await browser.waitUntil(async () => (await row.getText()).includes(CONTEXT), {
      timeout: 10000,
      timeoutMsg: "通知行展开体没有画出背景",
    });
    expect(await row.getText()).toContain("背景");
    // The expanded body ends with "查看实例详情" (view instance details): in a live session the host can open the side panel, and the projection recognizes this run's tool call id.
    await expectOpenRunLink(row);
    // The answer does not exist yet, and the row never quotes the answer's text.
    expect(await row.getText()).not.toContain("E2E_DWQ_ANSWER");

    // Card: the run is parked but still running, a warning-colored question chip growing in the header.
    const digest = runDigest(runId);
    expect(await digest.getAttribute("data-workflow-run-status")).toBe("running");
    const chip = await digest.$('[data-testid="workflow-digest-questions"]');
    await chip.waitForDisplayed({ timeout: 30000 });
    expect(await chip.getText()).toContain("1 个待答问题");

    // Sidebar running row: no question chip (questions are answered by the main agent, not the user), only the current stage.
    const line = await $('[data-workflow-run-line="true"]');
    await line.waitForDisplayed({ timeout: 30000 });
    expect(await line.getText()).toContain("核对");
    expect(await line.getText()).not.toContain("问题");

    // Side panel: clicking the question chip opens the whole run; the question hangs under its asker's row, with background, wait duration and question id.
    await chip.click();
    const question = await $(`[data-testid="workflow-run-question"][data-qid="${qid}"]`);
    await question.waitForDisplayed({ timeout: 30000 });
    expect(await question.getText()).toContain(QUESTION);
    expect(await question.getText()).toContain(qid);
    await expect(question.$('[data-testid="workflow-run-question-context"]')).toHaveText(CONTEXT);
    await expect(question.$('[data-testid="workflow-run-question-waited"]')).toBeExisting();
    // The asker is on a row, so it does not enter the trailing "待答问题" (pending questions) orphan block.
    await expect($('[data-testid="workflow-run-orphan-questions"]')).not.toBeExisting();

    // Exactly one notification per `escalation-raised`, never resent.
    expect(await countUpstreamRequests(ESCALATION_QUERY)).toBe(1);
  });

  it("DWQ-02 主代理作答：工具卡「已回答问题」，子代理下一次请求带着答案，问题行与芯片消失，通知行翻成「子代理的问题已回答」，run 完成", async function () {
    this.timeout(300000);
    expect(qid).not.toBe("");
    await sendV4Prompt("E2E_DWQ_REPLY_NOW 告诉子代理按 release-b.md 核对。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwq_resolve"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "ResolveWorkflowQuestion 未执行成功" },
    );
    const resolved = await getLatestUpstreamToolResultByToolCallId("toolu_dwq_resolve");
    expect(resolved?.content).toContain(`Answer delivered for question ${qid}`);

    // The answer verbatim becomes that escalate call's result: the last user message in the subagent's next request is exactly it.
    const resumedQuery: UpstreamRequestQuery = {
      includes: [SUBAGENT_MARKER],
      lastUserMessageIncludes: [ANSWER],
    };
    await waitForUpstreamRequest(resumedQuery, "子代理没有带着答案继续", 60000);
    expect(await countUpstreamRequests(resumedQuery)).toBe(1);

    await waitForV4AssistantMessageContaining("E2E_DWQ_DONE", 180000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知那一轮没有结束", 60000);
    const digest = runDigest(runId);
    await browser.waitUntil(
      async () => (await digest.getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 60000, timeoutMsg: "run 没有跑到完成" },
    );
    await expect(digest.$('[data-testid="workflow-digest-questions"]')).not.toBeExisting();
    await expect($('[data-testid="workflow-run-question"]')).not.toBeExisting();

    // The escalation row flips with the projection: the run is still in the projection, the qid no longer among pending questions.
    await waitForEscalationRow("子代理的问题已回答");
    // Answered once: no extra escalation notification appears just because it was answered.
    expect(await countUpstreamRequests(ESCALATION_QUERY)).toBe(1);

    // The answer lives only in the adjacent ResolveWorkflowQuestion tool card (folded into "processed" after this round wraps up, so expand first).
    const card = await revealToolRow(
      `[data-testid="${testId(TID_CHAT_TOOL_CALL_BLOCK, "toolu_dwq_resolve")}"]`,
    );
    await browser.waitUntil(
      async () => String(await card.getProperty("textContent")).includes("已回答问题"),
      { timeout: 15000, timeoutMsg: "作答工具卡没有写「已回答问题」" },
    );
    expect(String(await card.getProperty("textContent"))).toContain("E2E_DWQ_ANSWER");
  });
});

function gatePath() {
  return resolveE2ERuntimePath("dwq-gate");
}

/** Write the gate file: the script's `world.run("node", ...)` exits when it sees it, and the subagent starts work. */
async function openGate() {
  const path = gatePath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "open\n");
}

function runDigest(id: string) {
  return $(`${RUN_DIGEST}[data-workflow-run-id="${id}"]`);
}

/**
 * Send the launch instruction, approve, wait for the launch round to wrap up, and return the new run's id; on return the main agent is idle and the run parked on the gate.
 * The launch round wraps up first, so the escalation notification wakes its own round instead of being merged into the launch round.
 */
async function launchIdleRun() {
  await sendV4Prompt("E2E_DWQ_START 用工作流核对发布清单，子代理拿不准时会来问。");
  await approveV4Permission();
  await browser.waitUntil(
    async () =>
      (await getLatestUpstreamToolResultByToolCallId("toolu_dwq_create"))?.isError === false,
    { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
  );
  await waitForV4AssistantMessageContaining("E2E_DWQ_STARTED", 60000);
  await waitForV4Pane((pane) => !pane.canStop, "启动轮没有结束", 30000);

  let id = "";
  await browser.waitUntil(
    async () => {
      id = await browser.execute(
        (selector) =>
          Array.from(document.querySelectorAll(selector))
            .find((node) => node.getAttribute("data-workflow-run-status") === "running")
            ?.getAttribute("data-workflow-run-id") ?? "",
        RUN_DIGEST,
      );
      return id !== "";
    },
    { timeout: 60000, timeoutMsg: "run 卡没有进入 running" },
  );
  // The gate is not open yet: the subagent has not started, and there is no escalation notification.
  expect(await countUpstreamRequests(ESCALATION_QUERY)).toBe(0);
  return id;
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

/** Find that escalation notification row by kind word (the main text is the question itself, not the run name). */
async function waitForEscalationRow(kindLabel: string) {
  let found: WebdriverIO.Element | undefined;
  await browser.waitUntil(
    async () => {
      for (const row of await $$(NOTIFICATION_ROW)) {
        const text = String(await row.getProperty("textContent"));
        if (text.includes(kindLabel) && text.includes(QUESTION)) {
          found = row;
          return true;
        }
      }
      return false;
    },
    { timeout: 60000, timeoutMsg: `没有出现「${kindLabel}」升级通知行` },
  );
  return found!;
}

/** Wait for "查看实例详情" (view instance details) in the expanded body; on timeout, carry the run card and projection state into the failure message, telling a timing issue from a missing join. */
async function expectOpenRunLink(row: WebdriverIO.Element) {
  const appeared = await browser
    .waitUntil(async () => (await row.getText()).includes("查看实例详情"), { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  if (appeared) return;
  const digest = runDigest(runId);
  const digestExists = await digest.isExisting();
  const evidence = {
    rowText: await row.getText(),
    digestExists,
    digestStatus: digestExists ? await digest.getAttribute("data-workflow-run-status") : null,
    digestToolCallId: digestExists ? await digest.getAttribute("data-tool-call-id") : null,
  };
  throw new Error(`升级通知行展开体没有「查看实例详情」：${JSON.stringify(evidence)}`);
}

/** The wrap-up round folds tool rows into "processed": open every fold and wait for the target row to appear. */
async function revealToolRow(selector: string) {
  const row = $(selector);
  await browser.waitUntil(
    async () => {
      if (await isOutsideClosedHistory(selector)) return true;
      await openClosedHistoryFolds();
      return false;
    },
    { timeout: 30000, timeoutMsg: `工具行没有出现：${selector}` },
  );
  await row.waitForDisplayed({ timeout: 30000 });
  return row;
}
