// TT01-TT10 token budget reminder is off by default (docs/conversation-session-case-catalog.md "token budget reminder").
// For the spec see "Total-tokens reminder" in apps/spark-cli/docs/design/v2/loop/meta-user-context.md.
// The cases follow the flow covering each collection point: turn start, tool batch, output continuation, cold recovery, three kinds of compaction, subagent, old snapshot,
// chat completions. All assertions read the upstream request body: neither system nor messages has `<total_tokens>`.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  setInputValueByTestIdDom,
} from "#e2e/helpers/desktop-app";
import { getUpstreamRequestEvidence } from "#e2e/helpers/conversation-session-network";
import { ensureReadonlyToolFixtureFile } from "#e2e/helpers/conversation-session-readonly-tool";
import { refreshSeededOpenAIProvidersThroughSettings } from "#e2e/helpers/custom-openai-provider";
import { seedCustomOpenAIChatCompletionsProvider } from "#e2e/helpers/custom-openai-provider-store";
import { prepareIncomingMessageCapability } from "#e2e/helpers/incoming-message-capability";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { selectUpstreamProviderModelById } from "#e2e/helpers/upstream-provider";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4CompactMarker,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

type Block = Record<string, unknown> & { type?: string };
type Message = { role: string; content: unknown };
type Request = { messages: Message[]; system?: unknown };

const TAG = "<total_tokens>";
// The budget line written at the end of system when the switch is on; TT09 uses it to simulate an old snapshot written when the switch was on.
const LINE = "<total_tokens>15000000 tokens left</total_tokens>";
// With the switch off, the dynamic segment of the default system ends with the `# Memory, notes and feedback` segment.
const SYSTEM_END = "work from the context, not intermediate files.";

describe("TT token 预算提醒默认关闭", () => {
  before(async () => {
    await ensureReadonlyToolFixtureFile();
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  for (const mcs of [true, false]) {
    const M = mcs ? "MCS" : "PLAIN";
    const id = (step: number) => `tt-a${step}-${M.toLowerCase()}`;

    it(`TT01–TT04 ${M}：轮首、工具批次、输出续写和冷恢复后都没有提醒`, async function () {
      this.timeout(480_000);
      await prepareIncomingMessageCapability(mcs);

      await runTurn(`E2E_TT_A1_${M} Read the readonly fixture twice.`, `TT_A1_DONE_${M}`);
      const sessionId = await idleSessionId("A 第一轮没有完成");
      await runTurn(`E2E_TT_A2_${M} Read it once more.`, `TT_A2_DONE_${M}`);
      await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
      await selectV4TaskById(sessionId, 30_000);
      await waitForV4TimelineContaining(`TT_A2_DONE_${M}`);
      await runTurn(`E2E_TT_A3_${M} Read it after resume.`, `TT_A3_DONE_${M}`);

      // tt-a6 is the output continuation, and tt-a7 onward are requests after cold recovery.
      const requests = await requestsByFixture([1, 2, 3, 4, 5, 6, 7, 8].map(id));
      expectNoReminder(requests);
    });
  }

  it("TT05–TT07：auto、手动与 reactive compaction 前后都没有提醒", async function () {
    this.timeout(480_000);
    await prepareIncomingMessageCapability(true);

    // The second request's usage exceeds the auto-compaction threshold of the MCS model's 1000000 window.
    await runTurn("E2E_TT_C1 Read the readonly fixture three times.", "TT_C1_DONE");
    await waitForV4CompactMarker({ origin: "auto", status: "success" }, 90_000);
    await idleSessionId("C 第一轮没有完成");
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
      timeout: 15_000,
      timeoutMsg: "composer 输入框没有出现",
    });
    await clickV4Send();
    await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90_000);
    await idleSessionId("手动 compact 后没有回到空闲态");
    await runTurn("E2E_TT_C2 Read it after the manual compact.", "TT_C2_DONE");
    // The request after the tool batch returns prompt is too long, and retries after reactive compaction.
    await runTurn("E2E_TT_C3 Read it before the reactive compact.", "TT_C3_DONE");

    const requests = await requestsByFixture([
      "tt-c1",
      "tt-c2",
      "tt-c-auto-summary",
      "tt-c3",
      "tt-c4",
      "tt-c-manual-summary",
      "tt-c5",
      "tt-c6",
      "tt-c7",
      "tt-c8-too-long",
      "tt-c-reactive-summary",
      "tt-c9",
      "tt-c10",
    ]);
    expectNoReminder(requests, { summaries: [2, 5, 10] });
  });

  it("TT08：Explore 子 agent 与父会话的通知轮都没有提醒", async function () {
    this.timeout(300_000);
    await prepareIncomingMessageCapability(true);

    await sendV4Prompt("E2E_TT_S_PARENT Explore the readonly fixture in a subagent.");
    await waitForV4TimelineContaining("TT_S_PARENT_DONE", 120_000);
    await idleSessionId("S 通知轮没有完成");

    const requests = await requestsByFixture([
      "tt-s-parent-agent",
      "tt-s-child-1",
      "tt-s-child-2",
      "tt-s-parent-launched",
      "tt-s-parent-notified",
    ]);
    // The subagent's system ends with Notes, and likewise has no budget line.
    for (const child of [requests[1]!, requests[2]!])
      expect(systemText(child).endsWith("this note is about report files.)")).toBe(true);
    expectNoReminder(requests, { children: [1, 2] });
  });

  it("TT09：带预算行的旧快照原样使用到下一次 compaction", async function () {
    this.timeout(360_000);
    await prepareIncomingMessageCapability(true);

    await runTurn("E2E_TT_N1 hello.", "TT_N1_DONE");
    const sessionId = await idleSessionId("N 首轮没有完成");
    // Rewrite the snapshot after the app exits: append the budget line at the end of the dynamic segment, simulating a snapshot written when the switch was on.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => rewriteSnapshotWithLine(sessionId),
    });
    await selectV4TaskById(sessionId, 30_000);
    await waitForV4TimelineContaining("TT_N1_DONE");
    await runTurn("E2E_TT_N2 hello again.", "TT_N2_DONE");
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
      timeout: 15_000,
      timeoutMsg: "composer 输入框没有出现",
    });
    await clickV4Send();
    await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90_000);
    await idleSessionId("N 手动 compact 后没有回到空闲态");
    await runTurn("E2E_TT_N3 after compact.", "TT_N3_DONE");

    const [n1, n2, n3] = await requestsByFixture(["tt-n1", "tt-n2", "tt-n3"]);
    expect(systemText(n1!).endsWith(SYSTEM_END)).toBe(true);
    // The old snapshot is used as is: system is the first-turn system plus the budget line, the cache prefix is unchanged; no new reminder in messages.
    expect(systemText(n2!)).toBe(`${systemText(n1!)}\n\n${LINE}`);
    expect(messagesText(n2!)).not.toContain(TAG);
    // After compaction the system is rebuilt from the current code, no longer carrying the budget line.
    expectNoReminder([n1!, n3!]);
  });

  it("TT10：openai chat completions 的 system 与消息都没有提醒", async function () {
    this.timeout(300_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    await seedCustomOpenAIChatCompletionsProvider({
      modelId: OA_MODEL_ID,
      providerId: OA_PROVIDER_ID,
      providerName: OA_PROVIDER_NAME,
    });
    await refreshSeededOpenAIProvidersThroughSettings([OA_PROVIDER_NAME], {
      workspacePath: DEFAULT_WORKSPACE,
    });
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await selectUpstreamProviderModelById(OA_MODEL_ID, {
      includePlainModelFallback: false,
      providerId: OA_PROVIDER_ID,
      providerName: OA_PROVIDER_NAME,
    });

    await runTurn("E2E_TT_O1 Read the readonly fixture.", "TT_O1_DONE");
    await runTurn("E2E_TT_O2 hello again.", "TT_O2_DONE");

    expectNoReminder(await requestsByFixture(["tt-o1", "tt-o2", "tt-o3"]));
  });
});

const OA_MODEL_ID = "e2e-tt-openai-model";
const OA_PROVIDER_ID = "e2e-tt-openai-provider";
const OA_PROVIDER_NAME = "Total Tokens Chat Completions";

async function runTurn(prompt: string, done: string) {
  await sendV4Prompt(prompt);
  await waitForV4TimelineContaining(done, 120_000);
  await idleSessionId(`${prompt.split(" ")[0]} 没有完成`);
}

async function idleSessionId(timeoutMsg: string): Promise<string> {
  const snapshot = await waitForV4Pane(
    (current) => Boolean(current.sessionId && current.sessionId !== "draft") && !current.canStop,
    timeoutMsg,
    120_000,
  );
  return snapshot.sessionId!;
}

/** Get the upstream request by fixture id; each fixture matches only once. */
async function requestsByFixture(ids: string[]): Promise<Request[]> {
  const records = await getUpstreamRequestEvidence({});
  return ids.map((fixtureId) => {
    const record = records.find((item) => item.fixtureId === fixtureId);
    const request = record?.requestJson as Request | undefined;
    if (!request || !Array.isArray(request.messages)) throw new Error(`${fixtureId} 没有上游请求`);
    return request;
  });
}

/**
 * Neither system nor messages of each request has a budget reminder. The main session's system ends with the `# Memory, notes and feedback` segment;
 * the summary request's system is a compaction-specific prompt, and the subagent's system ends with Notes; only check that there is no reminder.
 */
function expectNoReminder(
  requests: Request[],
  options: { summaries?: number[]; children?: number[] } = {},
) {
  requests.forEach((request, index) => {
    expect(systemText(request)).not.toContain(TAG);
    expect(messagesText(request)).not.toContain(TAG);
    if (options.summaries?.includes(index) || options.children?.includes(index)) return;
    expect(systemText(request).endsWith(SYSTEM_END)).toBe(true);
  });
}

function systemText(request: Request): string {
  if (Array.isArray(request.system)) {
    return (request.system as Block[]).map((block) => String(block.text ?? "")).join("\u0000");
  }
  if (typeof request.system === "string") return request.system;
  const first = request.messages[0];
  return first?.role === "system" ? blocksText(first.content) : "";
}

/** All text in messages, including blocks inside tool_result; the system of chat completions is at messages[0] and does not count. */
function messagesText(request: Request): string {
  const skipFirst = request.system === undefined && request.messages[0]?.role === "system";
  return request.messages
    .filter((_, index) => !(skipFirst && index === 0))
    .map((message) => blocksText(message.content))
    .join("\n");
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

// Append the budget line at the end of the snapshot system's dynamic segment. node:sqlite provides only a synchronous interface; the app has exited at call time, so there is no concurrent write.
function rewriteSnapshotWithLine(sessionId: string) {
  const home = process.env.SPARK_E2E_HOME_DIR;
  if (!home) throw new Error("缺少 SPARK_E2E_HOME_DIR");
  const database = new DatabaseSync(join(home, ".spark", "cli", "db", "db.sqlite"));
  try {
    const id = `${sessionId}:runtime-prompt-snapshot`;
    const row = database.prepare("select data from session_entry where id = ?").get(id) as
      | { data: string }
      | undefined;
    if (!row) throw new Error(`没有 ${id}`);
    // The dynamic segment's JSON string ends with SYSTEM_END, immediately followed by the closing quote.
    const needle = `${SYSTEM_END}"`;
    if (row.data.split(needle).length !== 2) throw new Error("快照里没有唯一的动态段结尾");
    if (row.data.includes(TAG)) throw new Error("快照里已有预算行");
    const line = JSON.stringify(`\n\n${LINE}`).slice(1, -1);
    database
      .prepare("update session_entry set data = ? where id = ?")
      .run(row.data.replace(needle, `${SYSTEM_END}${line}"`), id);
  } finally {
    database.close();
  }
}
