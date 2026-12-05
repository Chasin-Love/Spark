import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  TID_CHAT_TOOL_CALL_BLOCK,
  TID_TASK_ITEM,
  TID_V4_ROW,
  TID_V4_SUBAGENT_OPEN_SIDE_PANE,
  testId,
} from "@spark/shared/test-ids";
import { releaseControlledReplay, waitForControlledReplay } from "#e2e/helpers/controlled-replay";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import {
  expandAssistantHistoriesWithContent,
  waitForFoldedToolCallBlockByToolCallId,
  waitForToolCallBlockByToolCallId,
} from "#e2e/helpers/conversation-session-tool";
import { ensureToolCrossProductFullAccessMode } from "#e2e/helpers/conversation-session-tool-cross-product";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart";
import {
  getV4ComposerBackgroundWorkCounts,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const PARENT = "E2E_SAT32_PARENT";
const PARENT_AFTER_FAILURE = "E2E_SAT32_PARENT_AFTER_FAILURE";
const RESUME = "E2E_SAT32_RESUME";
const CHILD_DONE = "E2E_SAT32_CHILD_DONE";
const RESUME_ACK = "E2E_SAT32_RESUME_ACK";
const NOTIFICATION_DONE = "E2E_SAT32_NOTIFICATION_DONE";
const AGENT_CALL = "toolu_e2e_sat32_agent";
const SEND_MESSAGE_CALL = "toolu_e2e_sat32_send_message";
const CHILD_RESUMED_FIXTURE = "subagent-cold-failed-resume-child-resumed";
const paths = getE2EAppDataPaths();

interface ChildEntry {
  childSessionId: string;
  inAgentCard: boolean;
}

// Regression 2026-11-10: after a foreground Agent fails and the App restarts, the registry is empty and SendMessage used to not find the target;
// after it was found again the App cold load could not read the failed Agent's agentId, and the resumed run started a separate row in the SendMessage turn.
describe("SAT32 失败的前台 Agent 冷恢复后续接", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SAT32: App 重启后 SendMessage 续接失败的 Agent，仍只有原 Agent 卡片", async function () {
    this.timeout(300000);
    await prepareV4ConversationE2E();
    await ensureToolCrossProductFullAccessMode();

    await sendV4PromptAndWaitAccepted(
      `${PARENT}: call Agent exactly once in the foreground, then finish.`,
      PARENT,
      "SAT32 首轮用户消息没有进入 timeline",
      90000,
    );
    await waitForV4AssistantMessageContaining(PARENT_AFTER_FAILURE, 90000);
    await waitForV4Pane((state) => !state.canStop, "SAT32 首轮没有收口", 30000);
    await waitForUpstreamRequest(
      { includes: [PARENT, AGENT_CALL, "agentId: agent_"] },
      "同步失败结果没有把 agentId 交给父模型",
      30000,
    );
    expect((await waitForToolCallBlockByToolCallId(AGENT_CALL, 30000)).status).toBe("failed");
    const parentId = (await getV4PaneSnapshot()).sessionId;
    if (!parentId) throw new Error("missing parent session");
    const [childId] = readChildIds(parentId);
    if (!childId) throw new Error("失败的 Agent 没有持久化 subagent_child");
    expect(await waitForChildEntries([childId], "实时失败卡片没有子会话入口")).toEqual([
      { childSessionId: childId, inAgentCard: true },
    ]);

    // Really restart the CLI: the registry is cleared, and the parent timeline can only be cold loaded from the transcript.
    await restartIntoWorkspacePreservingProfile();
    const parent = $(`[data-testid="${testId(TID_TASK_ITEM, parentId)}"]`);
    await parent.waitForDisplayed({ timeout: 30000 });
    await parent.click();
    await waitForV4AssistantMessageContaining(PARENT_AFTER_FAILURE, 30000);
    // Fix point: cold load restores the failed card's identity and child session entry from the structured agentId / childSessionId on the part.
    expect(await waitForChildEntries([childId], "冷加载后失败卡片没有子会话入口")).toEqual([
      { childSessionId: childId, inAgentCard: true },
    ]);

    await sendV4PromptAndWaitAccepted(
      `${RESUME}: call SendMessage exactly once for the failed agent, then finish.`,
      RESUME,
      "SAT32 续接用户消息没有进入 timeline",
      90000,
    );
    await waitForV4AssistantMessageContaining(RESUME_ACK, 90000);
    // The card is read as soon as it appears, so wait until the parent turn closes with body text and the card is folded into the work record before reading the final state.
    expect((await waitForFoldedToolCallBlockByToolCallId(SEND_MESSAGE_CALL, 30000)).status).toBe(
      "completed",
    );

    // Resume in progress: the child's output stops midway (controlled stream). The resumed SubagentSpawned and the background task are in the same projection batch,
    // wait for the Composer to show this one running Agent, then check that it hangs on the original card and no bare subagent row was started separately.
    await waitForControlledReplay(CHILD_RESUMED_FIXTURE);
    await browser.waitUntil(
      async () => (await getV4ComposerBackgroundWorkCounts())?.subagentCount === 1,
      { timeout: 30000, timeoutMsg: "续接的 Agent 没有作为运行中的后台任务出现" },
    );
    expect(await waitForChildEntries([childId], "续接进行中子会话入口不唯一")).toEqual([
      { childSessionId: childId, inAgentCard: true },
    ]);
    expect(await readBareSubagentRowTexts()).toEqual([]);
    await releaseControlledReplay(CHILD_RESUMED_FIXTURE);

    await waitForV4AssistantMessageContaining(NOTIFICATION_DONE, 120000);
    await waitForV4Pane((state) => !state.canStop, "SAT32 完成通知轮没有收口", 30000);
    await waitForUpstreamRequest(
      { includes: [RESUME, CHILD_DONE, "<task-notification>", "<status>completed</status>"] },
      "续接运行的完成通知没有回到父模型",
      30000,
    );

    // Fix point: the resumed run returns to the original Agent card, and does not start a bare subagent row in the SendMessage turn.
    expect(await waitForChildEntries([childId], "续接后子会话入口不唯一")).toEqual([
      { childSessionId: childId, inAgentCard: true },
    ]);
    expect(await readBareSubagentRowTexts()).toEqual([]);
    expect(readChildIds(parentId)).toEqual([childId]);
  });
});

function readChildIds(parentId: string): string[] {
  const db = new DatabaseSync(join(paths.storageRoot, "cli", "db", "db.sqlite"), {
    readOnly: true,
  });
  try {
    const rows = db
      .prepare("SELECT id FROM session WHERE parent_id = ? AND task_type = 'subagent_child'")
      .all(parentId) as { id: string }[];
    return rows.map((row) => row.id);
  } finally {
    db.close();
  }
}

/** All child session entries on the page, and whether they are inside the original Agent card. */
async function readChildEntries(): Promise<ChildEntry[]> {
  await expandAssistantHistoriesWithContent();
  return browser.execute(
    (prefix, agentCardTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}-"]`)).map(
        (element) => ({
          childSessionId: (element.getAttribute("data-testid") ?? "").slice(prefix.length + 1),
          inAgentCard: element.closest(`[data-testid="${agentCardTestId}"]`) !== null,
        }),
      ),
    TID_V4_SUBAGENT_OPEN_SIDE_PANE,
    testId(TID_CHAT_TOOL_CALL_BLOCK, AGENT_CALL),
  );
}

async function waitForChildEntries(
  childIds: readonly string[],
  timeoutMsg: string,
): Promise<ChildEntry[]> {
  let entries: ChildEntry[] = [];
  await browser
    .waitUntil(
      async () => {
        entries = await readChildEntries();
        return (
          entries.length === childIds.length &&
          entries.every((entry, index) => entry.childSessionId === childIds[index])
        );
      },
      { timeout: 30000, timeoutMsg },
    )
    .catch(() => undefined);
  return entries;
}

/**
 * A subagent row not paired with an Agent card renders only the `<type> · <status>` summary.
 * The status takes the values of SubagentRow.status (running / success / failed / cancelled):
 * it was originally written as completed, and a completed bare row shows `· success`, which could not match, so this check always passed.
 */
async function readBareSubagentRowTexts(): Promise<string[]> {
  await expandAssistantHistoriesWithContent();
  return browser.execute(
    (rowPrefix) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${rowPrefix}-"]`))
        .map((element) => (element.textContent ?? "").trim())
        .filter((text) => /^\S+ · (running|success|failed|cancelled)\b/u.test(text)),
    TID_V4_ROW,
  );
}
