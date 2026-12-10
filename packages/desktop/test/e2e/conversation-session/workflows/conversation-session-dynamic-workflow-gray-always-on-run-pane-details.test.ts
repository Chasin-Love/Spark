import {
  TID_CHAT_MODEL_SELECT_GROUP,
  TID_CHAT_MODEL_SELECT_ITEM,
  testId,
} from "@spark/shared/test-ids";
import type { ChainablePromiseElement } from "webdriverio";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  UPSTREAM_PROVIDER_ID,
  UPSTREAM_SECONDARY_MODEL,
  ensureUpstreamModelForE2E,
  getUpstreamProviderModelValues,
  selectUpstreamModel,
  selectUpstreamThoughtLevel,
} from "#e2e/helpers/upstream-provider";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
} from "#e2e/helpers/conversation-session-network";

// The run side panel's details and the "Configure" popover (docs/dynamic-workflow/presentation.md, "The run pane", "The run state
// the pane draws」「The settings popover」、docs/dynamic-workflow/launch.md「Changing a run's settings
// from the GUI」「Models the script names」、docs/dynamic-workflow/authoring.md「Choosing a model per
// subagent」）：
// A completed run's side panel writes the result, usage and each subagent's model; an errored run writes the error body; on a running run the popover
// first tunes concurrency in place, then switches the subagent model, the latter a script-preserving amend, the side panel following to the new run, the new and old ends each writing
// "调整自" (amended from) and "已被替代" (replaced).
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay decides only model calls (main agent and subagents); real Skill, compile, confirmation window, model resolution, run engine,
// subagent sessions, GUI configure commands, settings turns and notifications still go through the product chain. The long-running subagent's answer is suspended on a controlled stream, keeping the run running during the configure;
// that request aborts when the old run is replaced, not raced by delay.
const RUN_DIGEST = '[data-workflow-run-digest="true"]';
const digestOf = (runId: string) => $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
const POPOVER = '[data-testid="workflow-run-settings-popover"]';
const SECONDARY_MODEL = UPSTREAM_SECONDARY_MODEL;
const SESSION_MODEL_WORD = "会话模型";
const LIVE_RUN_NAME = "E2E 长跑";

// The text of the last user message in the request (the settings turn and the notification arrive merged in one message).
function lastUserMessageText(requestJson: unknown): string {
  const messages = (requestJson as { messages?: { role: string; content: unknown }[] } | undefined)
    ?.messages;
  const last = messages?.findLast((message) => message.role === "user");
  if (typeof last?.content === "string") return last.content;
  return ((last?.content as { text?: string }[] | undefined) ?? [])
    .map((part) => part.text ?? "")
    .join("\n");
}

function launchedRunId(content: string | undefined): string {
  const launched = /started in the background with ID: (\S+?)\./u.exec(content ?? "");
  expect(launched).not.toBeNull();
  return launched![1]!;
}

async function waitForToolSuccess(toolCallId: string): Promise<string> {
  await browser.waitUntil(
    async () => (await getLatestUpstreamToolResultByToolCallId(toolCallId))?.isError === false,
    { timeout: 60000, timeoutMsg: `${toolCallId} 未执行成功` },
  );
  return launchedRunId((await getLatestUpstreamToolResultByToolCallId(toolCallId))?.content);
}

async function waitForTurnEnd(marker: string) {
  await waitForV4AssistantMessageContaining(marker, 120000);
  await waitForV4Pane((pane) => !pane.canStop, `${marker} 那一轮未结束`, 60000);
}

// The side panel's root element carries the run id and status; the Stop button is always drawn, used to tell the side panel from the card in chat. The panel may hold
// several run tabs at once; only the currently visible one counts.
async function visiblePaneRunId(): Promise<string | null> {
  return browser.execute(() => {
    for (const cancel of document.querySelectorAll<HTMLElement>(
      '[data-testid="workflow-run-cancel"]',
    )) {
      if (cancel.getClientRects().length === 0) continue;
      const pane = cancel.closest<HTMLElement>("[data-workflow-run-id]");
      if (pane) return pane.dataset.workflowRunId ?? null;
    }
    return null;
  });
}

const paneOf = (runId: string) =>
  $(`div[data-workflow-run-id="${runId}"]:has([data-testid="workflow-run-cancel"])`);

async function openPaneFromDigest(runId: string) {
  const digest = digestOf(runId);
  await digest.waitForExist({ timeout: 60000 });
  await digest.scrollIntoView({ block: "center" });
  await digest.$('[data-testid="workflow-card-open-details"]').click();
  await browser.waitUntil(async () => (await visiblePaneRunId()) === runId, {
    timeout: 30000,
    timeoutMsg: `run ${runId} 的侧板没有打开`,
  });
  return paneOf(runId);
}

// getText may read an empty string during the fold/expand animation: always read textContent.
async function textOf(element: ChainablePromiseElement): Promise<string> {
  return String(await element.getProperty("textContent"));
}

async function openPhase(section: WebdriverIO.Element) {
  if ((await section.getAttribute("data-phase-open")) !== "true") {
    await section.$('[data-testid="workflow-run-phase-toggle"]').click();
  }
  await section.$('[data-testid="workflow-run-phase-body"]').waitForDisplayed({ timeout: 10000 });
}

// The settings turn leaves a "已调整设置 · ..." (settings adjusted - ...) row in the transcript (WorkflowSettingsChangeRow, no run id attribute): find it by text.
// A finished round's rows live in the "processed" fold (collapsed by default): if not found, expand all collapsed folds until it appears.
async function waitForSettingsChangeRow(...needles: string[]) {
  await browser.waitUntil(
    async () =>
      browser.execute((wanted: string[]) => {
        const found = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="workflow-settings-change-row"]'),
        ).some((row) => wanted.every((needle) => (row.textContent ?? "").includes(needle)));
        if (found) return true;
        for (const trigger of document.querySelectorAll<HTMLElement>(
          '[data-testid^="chat-assistant-history-trigger-"][data-history-open="false"]',
        )) {
          trigger.click();
        }
        return false;
      }, needles),
    { timeout: 30000, timeoutMsg: `转写里没有设置行：${needles.join(" · ")}` },
  );
}

async function consequenceText(): Promise<string> {
  return (await textOf($('[data-testid="workflow-run-settings-consequence"]'))).trim();
}

// The popover's model menu and the composer's are the same ModelConfigSelect: on wide screens grouped by provider (a submenu),
// or possibly a flat list of model items. Handle both shapes; on failure carry the items the menu showed into the error message.
async function pickSettingsModel(modelId: string) {
  const itemIds = getUpstreamProviderModelValues(modelId).map((value) =>
    testId(TID_CHAT_MODEL_SELECT_ITEM, value),
  );
  const groupId = testId(TID_CHAT_MODEL_SELECT_GROUP, `registry-provider:${UPSTREAM_PROVIDER_ID}`);
  await $('[data-testid="workflow-run-settings-model-trigger"]').click();
  try {
    await browser.waitUntil(
      async () =>
        browser.execute(
          (items: string[], group: string) => {
            const find = (id: string) =>
              document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(id)}"]`);
            if (items.some((id) => find(id) !== null)) return true;
            const groupElement = find(group);
            if (groupElement) {
              groupElement.focus();
              for (const name of ["pointerenter", "mouseenter", "mousemove"]) {
                groupElement.dispatchEvent(
                  new MouseEvent(name, { bubbles: true, cancelable: true, view: window }),
                );
              }
              groupElement.click();
            }
            return false;
          },
          itemIds,
          groupId,
        ),
      { timeout: 30000 },
    );
  } catch (error) {
    const seen = await browser.execute(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
        .map((element) => element.dataset.testid ?? "")
        .filter((id) => id.startsWith("chat-model-select-")),
    );
    throw new Error(`配置弹层的模型菜单里没有 ${modelId}；菜单项：${JSON.stringify(seen)}`, {
      cause: error,
    });
  }
  await browser.execute((items: string[]) => {
    for (const id of items) {
      const element = document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(id)}"]`);
      if (element) {
        element.click();
        return;
      }
    }
  }, itemIds);
}

describe("动态工作流 · run 侧板细节与配置弹层", () => {
  let okRunId = "";
  let failRunId = "";
  let liveRunId = "";
  let amendedRunId = "";

  before(async () => {
    await prepareV4ConversationE2E();
    // The popover switches to a second model: add the recording-time second model to the E2E provider, then switch the composer back to the session model.
    await ensureUpstreamModelForE2E(SECONDARY_MODEL);
    await selectUpstreamModel();
    await selectUpstreamThoughtLevel();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWR-04 完成的 run：侧板写出结果面板、用量行与 run 的子代理模型，点名模型的子代理行带自己的模型；完成的 run 不能配置", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWD_OK_START 用工作流核对材料并成文，子代理用 deepseek-v4-pro。");
    await approveV4Permission();
    okRunId = await waitForToolSuccess("toolu_dwd_create_ok");
    // The tool reply states the resolved canonical strings: the run's subagent_model and the model the script names (launch.md, "Models the script names").
    const created = await getLatestUpstreamToolResultByToolCallId("toolu_dwd_create_ok");
    expect(created?.content).toContain(SECONDARY_MODEL);
    expect(created?.content).toContain("Models named in the script");

    await browser.waitUntil(
      async () =>
        (await digestOf(okRunId).isExisting()) &&
        (await digestOf(okRunId).getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "核对成文 run 没有跑到 completed" },
    );
    await waitForTurnEnd("E2E_DWD_OK_DONE");

    // Each subagent really runs on its model: the checker whose model is named goes on its own model, the writer follows the run's subagent_model.
    const [checkRequest] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_DWD_TASK_CHECK"],
    });
    const [writeRequest] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_DWD_TASK_WRITE"],
    });
    expect((checkRequest?.requestJson as { model?: string } | undefined)?.model).toBe(
      "deepseek-v4-flash",
    );
    expect((writeRequest?.requestJson as { model?: string } | undefined)?.model).toBe(
      SECONDARY_MODEL,
    );

    const pane = await openPaneFromDigest(okRunId);
    expect(await pane.getAttribute("data-workflow-run-status")).toBe("completed");

    // Result panel: completed writes "结果" (result) and the hint "结果已作为后台结果送进会话" (the result was delivered into the session as a background result).
    const result = pane.$('[data-testid="workflow-run-result"]');
    await result.waitForExist({ timeout: 30000 });
    expect(await textOf(result)).toContain("结果");
    expect(await textOf(result)).toContain("本实例已完成");
    await expect(pane.$('[data-testid="workflow-run-error"]')).not.toBeExisting();

    // Summary row: the model is the first word "子代理 {model}" (subagent {model}), followed by subagent count, steps and tokens.
    const usage = pane.$('[data-testid="workflow-run-usage"]');
    await browser.waitUntil(async () => /2\/2/u.test(await textOf(usage)), {
      timeout: 30000,
      timeoutMsg: "侧板摘要行没有写出 2/2 步",
    });
    const usageText = await textOf(usage);
    expect(usageText).toMatch(new RegExp(`^\\s*子代理 [^·]*${SECONDARY_MODEL}`, "u"));
    expect(usageText).toContain("tokens");
    // Model section: only the name is on screen, the canonical string in the tooltip; a completed run cannot be configured, so it is text, not a button,
    // and the status header has no Configure either.
    const modelSegment = pane.$('[data-testid="workflow-run-subagent-model"]');
    expect(await modelSegment.getTagName()).toBe("span");
    expect(await modelSegment.getAttribute("title")).toContain(`/${SECONDARY_MODEL}`);
    await expect(pane.$('[data-testid="workflow-run-configure"]')).not.toBeExisting();

    // Spine: the checker whose model the persona names carries its model name at the row's tail; the writer runs on the run's model, its row not repeating it.
    const sections = await pane.$$('[data-testid="workflow-run-phase"]');
    expect(sections).toHaveLength(2);
    for (const section of sections) await openPhase(section);
    const modelsByAgent: Record<string, string | null> = {};
    for (const pill of await pane.$$('[data-testid="workflow-agent-pill"]')) {
      const text = String(await pill.getProperty("textContent"));
      const name = ["核对员", "撰写员"].find((candidate) => text.includes(candidate));
      if (name === undefined) continue;
      const model = pill.$('[data-testid="workflow-run-agent-model"]');
      modelsByAgent[name] = (await model.isExisting())
        ? String(await model.getProperty("textContent"))
        : null;
    }
    expect(modelsByAgent["核对员"]).toContain("deepseek-v4-flash");
    expect(modelsByAgent["撰写员"]).toBeNull();
  });

  it("DWR-05 出错的 run：侧板写「实例出错」与脚本抛出的错误正文；出错的 run 可以配置，弹层的后果句是「重试」", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWD_FAIL_START 用工作流取证。");
    await approveV4Permission();
    failRunId = await waitForToolSuccess("toolu_dwd_create_fail");
    await browser.waitUntil(
      async () =>
        (await digestOf(failRunId).isExisting()) &&
        (await digestOf(failRunId).getAttribute("data-workflow-run-status")) === "errored",
      { timeout: 120000, timeoutMsg: "取证 run 没有到达 errored" },
    );
    await waitForTurnEnd("E2E_DWD_FAIL_DONE");

    const pane = await openPaneFromDigest(failRunId);
    expect(await pane.getAttribute("data-workflow-run-status")).toBe("errored");
    // Error panel: title "实例出错" (instance errored), body is the sentence the script threw; no "结果" (result) panel.
    const errorPanel = pane.$('[data-testid="workflow-run-error"]');
    await errorPanel.waitForExist({ timeout: 30000 });
    expect(await textOf(errorPanel)).toContain("实例出错");
    expect(await textOf(pane.$('[data-testid="workflow-run-error-message"]'))).toContain(
      "E2E_DWD_FAIL_REASON 证据不足，无法继续",
    );
    await expect(pane.$('[data-testid="workflow-run-result"]')).not.toBeExisting();

    // An errored run can be configured (launch.md, "Which runs can be configured"): when the popover opens both items sit at the run's
    // settings, and without changes there is no consequence sentence; nudge the stepper and the consequence sentence is the errored state's "重试" (retry). Do not apply, close with Esc.
    await pane.$('[data-testid="workflow-run-configure"]').click();
    await $(POPOVER).waitForDisplayed({ timeout: 10000 });
    expect(await consequenceText()).toBe("");
    expect(await $('[data-testid="workflow-run-settings-apply"]').isEnabled()).toBe(false);
    await $('[data-testid="workflow-run-settings-bound-decrease"]').click();
    expect(await consequenceText()).toBe("将以新设置另起一次运行重试，已完成的步骤会保留。");
    await browser.keys("Escape");
    await $(POPOVER).waitForExist({ reverse: true, timeout: 10000 });
    expect(await pane.getAttribute("data-workflow-run-status")).toBe("errored");
  });

  it("DWR-06 在跑的 run：弹层只调并发就地生效；换子代理模型是修订，侧板跟到新 run，新旧两端写出「调整自」与「已被替代」", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWD_LIVE_START 用工作流准备材料后长跑。");
    await approveV4Permission();
    liveRunId = await waitForToolSuccess("toolu_dwd_create_live");
    // The preparer is done and the long-runner's answer is suspended: the run stays running.
    await browser.waitUntil(
      async () =>
        (await digestOf(liveRunId)
          .$('[data-testid="workflow-agent-pill"][data-agent-status="done"]')
          .isExisting()) &&
        (await digestOf(liveRunId)
          .$('[data-testid="workflow-agent-pill"][data-agent-status="running"]')
          .isExisting()),
      { timeout: 60000, timeoutMsg: "准备员没有做完，或长跑员没有进入运行态" },
    );
    await waitForTurnEnd("E2E_DWD_LIVE_STARTED");

    const pane = await openPaneFromDigest(liveRunId);
    expect(await pane.getAttribute("data-workflow-run-status")).toBe("running");
    // The run did not pick its own model: the summary row writes no model section.
    await expect(pane.$('[data-testid="workflow-run-subagent-model"]')).not.toBeExisting();

    // 1) The popover starts from the run's current settings: the model is the session model (with a "会话模型" - session model badge), the stepper sits at default concurrency D.
    await pane.$('[data-testid="workflow-run-configure"]').click();
    const popover = $(POPOVER);
    await popover.waitForDisplayed({ timeout: 10000 });
    expect(await textOf(popover)).toContain("配置工作流");
    expect(await textOf($('[data-testid="workflow-run-settings-model-badge"]'))).toBe(
      SESSION_MODEL_WORD,
    );
    const boundInput = $('[data-testid="workflow-run-settings-bound-value"]');
    const defaultBound = Number(await boundInput.getValue());
    expect(defaultBound).toBeGreaterThan(0);
    expect(await textOf($('[data-testid="workflow-run-settings-bound"]'))).toContain("= 默认");
    expect(await consequenceText()).toBe("");
    expect(await $('[data-testid="workflow-run-settings-apply"]').isEnabled()).toBe(false);

    // 2) Only raise the cap by one notch: the run is going, it takes effect in place, no new run.
    await $('[data-testid="workflow-run-settings-bound-increase"]').click();
    await expect(boundInput).toHaveValue(String(defaultBound + 1));
    expect(await textOf($('[data-testid="workflow-run-settings-bound"]'))).toContain(
      `默认 ${defaultBound}`,
    );
    expect(await consequenceText()).toBe("立即应用到当前运行，不会新起一次运行。");
    await $('[data-testid="workflow-run-settings-apply"]').click();
    await popover.waitForExist({ reverse: true, timeout: 30000 });
    // In-place concurrency tuning: the side panel is still the same run, the chip reads the new boundary; the settings turn's row names the same run.
    const chip = pane.$('[data-testid="workflow-run-concurrency"]');
    await browser.waitUntil(
      async () =>
        (await chip.isExisting()) &&
        new RegExp(`^最大并发数 ${defaultBound + 1}\\b`, "u").test((await textOf(chip)).trim()),
      { timeout: 30000, timeoutMsg: `侧板没有出现「最大并发数 ${defaultBound + 1}」芯片` },
    );
    expect(await visiblePaneRunId()).toBe(liveRunId);
    // An in-place settings turn has only a row, no card (presentation.md, "The run card").
    await waitForSettingsChangeRow("已调整设置", `最多 ${defaultBound + 1} 个同时运行`);
    expect(await pane.getAttribute("data-workflow-run-status")).toBe("running");

    // 3) Open again: the stepper starts from the run's own boundary; switching the subagent model = stopping the current run and starting anew with new settings.
    await paneOf(liveRunId).$('[data-testid="workflow-run-configure"]').click();
    await popover.waitForDisplayed({ timeout: 10000 });
    await expect(boundInput).toHaveValue(String(defaultBound + 1));
    await pickSettingsModel(SECONDARY_MODEL);
    await browser.waitUntil(
      async () =>
        (await consequenceText()) === "将停止当前运行，以新设置另起一次运行，已完成的步骤会保留。",
      { timeout: 10000, timeoutMsg: "换模型后后果句不是「将停止当前运行……」" },
    );
    expect(await $('[data-testid="workflow-run-settings-model-badge"]').isExisting()).toBe(false);
    await $('[data-testid="workflow-run-settings-apply"]').click();
    await popover.waitForExist({ reverse: true, timeout: 30000 });

    // 4) The side panel follows the workflow: the same tab swaps to the new run (presentation.md, "The settings popover").
    await browser.waitUntil(
      async () => {
        const visible = await visiblePaneRunId();
        return visible !== null && visible !== liveRunId;
      },
      { timeout: 30000, timeoutMsg: "接受修订后侧板没有换成新 run" },
    );
    amendedRunId = (await visiblePaneRunId())!;
    const amendedPane = paneOf(amendedRunId);
    // The amend's settings turn: one row says the model changed, the new run's card hangs below; the old card becomes "工作流已被替代" (workflow replaced).
    await waitForSettingsChangeRow("已调整设置", SECONDARY_MODEL);
    await digestOf(amendedRunId).waitForExist({ timeout: 30000 });
    await browser.waitUntil(
      async () => (await digestOf(liveRunId).getAttribute("aria-label")) === "工作流已被替代",
      { timeout: 30000, timeoutMsg: "旧 run 卡没有变成「工作流已被替代」" },
    );
    expect(await textOf(amendedPane.$('[data-testid="workflow-run-amends"]'))).toContain(
      `调整自 run${liveRunId}`,
    );
    const provenance = amendedPane.$('[data-testid="workflow-run-provenance"]');
    await provenance.waitForExist({ timeout: 30000 });
    expect(await textOf(provenance)).toContain("由你调整设置");
    expect(await textOf(provenance)).toContain("子代理模型");
    await browser.waitUntil(
      async () =>
        new RegExp(`子代理 [^·]*${SECONDARY_MODEL}`, "u").test(
          await textOf(amendedPane.$('[data-testid="workflow-run-usage"]')),
        ),
      { timeout: 30000, timeoutMsg: "新 run 的摘要行没有写出新的子代理模型" },
    );

    // The new run re-runs the long-runner (one real request on the new model) and completes; the preparer's step is imported as cache, sending no request.
    await browser.waitUntil(
      async () => (await amendedPane.getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "修订出来的新 run 没有跑到 completed" },
    );
    const longRequest = (
      await getUpstreamRequestEvidence({ lastUserMessageIncludes: ["E2E_DWD_TASK_LONG"] })
    ).find((record) => record.fixtureId === "dwd-agent-long");
    expect((longRequest?.requestJson as { model?: string } | undefined)?.model).toBe(
      SECONDARY_MODEL,
    );
    expect(await countUpstreamRequests({ lastUserMessageIncludes: ["E2E_DWD_TASK_PREP"] })).toBe(1);

    // 5) The old run's side panel: sits at "已被替代" (replaced), the lineage row points to the successor and is clickable; a replaced run cannot be configured.
    await openPaneFromDigest(liveRunId);
    const oldPane = paneOf(liveRunId);
    expect(await oldPane.getAttribute("data-workflow-run-status")).toBe("stopped");
    const supersededBy = oldPane.$('[data-testid="workflow-run-superseded-by"]');
    await supersededBy.waitForExist({ timeout: 30000 });
    expect(await textOf(supersededBy)).toContain(`已被替代，后继 run${amendedRunId}`);
    await expect(oldPane.$('[data-testid="workflow-run-configure"]')).not.toBeExisting();
    await expect(oldPane.$('[data-testid="workflow-run-amends"]')).not.toBeExisting();
    await supersededBy.click();
    await browser.waitUntil(async () => (await visiblePaneRunId()) === amendedRunId, {
      timeout: 30000,
      timeoutMsg: "点「已被替代」没有打开后继 run 的侧板",
    });

    // The new run's completion notification wakes the main agent; the replaced old run gets no separate notification.
    await waitForTurnEnd("E2E_DWD_LIVE_DONE");
    expect(
      await countUpstreamRequests({
        lastUserMessageIncludes: ["<task-notification>", `<task-id>${liveRunId}</task-id>`],
      }),
    ).toBe(0);

    // The settings turn reuses the run's name (launch.md, "The settings turn"): both settings texts the model reads write
    // `run {A} ("{name}")`, and the new run's notification is also titled by this name, not a run id string.
    const [notified] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["<task-notification>", "<tool-use-id>settings-"],
    });
    expect(notified?.fixtureId).toBe("dwd-live-notified");
    const notifiedText = lastUserMessageText(notified?.requestJson);
    expect(notifiedText).toContain(
      `Changed the settings of workflow run ${liveRunId} ("${LIVE_RUN_NAME}") from the GUI: at most ${defaultBound + 1} of its subagents run at once.`,
    );
    expect(notifiedText).toContain(
      `Changed the settings of workflow run ${liveRunId} ("${LIVE_RUN_NAME}") from the GUI: its subagents now run on`,
    );
    expect(notifiedText).toContain(`<description>${LIVE_RUN_NAME}</description>`);
  });
});
