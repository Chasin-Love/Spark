import assert from "node:assert/strict";
import type { ISparkTaskService } from "@spark/services";
import type { BotProvider, SparkStreamEvent } from "@spark/shared";
import {
  createBotModelSelectionView,
  createBotsServiceHarness,
  createFeishuConfig,
  createRecordingFeishuFetch,
  readBotSyntheticFixture,
  type RecordedRequest,
} from "#e2e/bots/helpers/bots-service-harness";

type Prompt = Parameters<ISparkTaskService["sendPrompt"]>[0];
type Harness = ReturnType<typeof createBotsServiceHarness>;
type InboundAttachments = Parameters<Harness["service"]["handleInboundMessage"]>[0]["attachments"];

const TASK_ID = "task-e2e-bot";
// Typing in Telegram/WeChat is re-sent every 4 seconds; the observation window must exceed one cycle to prove it has stopped.
const TYPING_OBSERVE_MS = 5_000;
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9xkAAAAASUVORK5CYII=";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Identify Typing requests by channel: Telegram sendChatAction, WeChat sendtyping, Feishu Typing reaction. */
function typingRequests(requests: RecordedRequest[]): RecordedRequest[] {
  return requests.filter((request) => /sendChatAction|\/sendtyping|\/reactions/u.test(request.url));
}

function feishuReactionDeletes(requests: RecordedRequest[]): number {
  return requests.filter((r) => r.url.includes("/reactions") && r.method === "DELETE").length;
}

function setupProvider(provider: BotProvider) {
  const requests: RecordedRequest[] = [];
  const feishuFetch = createRecordingFeishuFetch(requests);
  globalThis.fetch = async (input, init) => {
    if (provider === "feishu") {
      // The shared stand-in matches /im/v1/messages first, so a reaction POST gets no reaction_id and the delete is skipped;
      // real Feishu returns a reaction_id, and it is filled in here by the real response, so that the deletion of the Typing reaction can be observed.
      if (String(input).includes("/reactions") && init?.method === "POST") {
        requests.push({ url: String(input), method: "POST" });
        return Response.json({ code: 0, data: { reaction_id: "e2e-typing-reaction" } });
      }
      return feishuFetch(input, init);
    }
    requests.push({ url: String(input), method: init?.method ?? "GET" });
    // WeChat sendtyping needs a typing_ticket first.
    return new Response(JSON.stringify({ ok: true, ret: 0, typing_ticket: "e2e-ticket" }));
  };
  const config = createFeishuConfig();
  const bot = {
    ...config.bots[0]!,
    provider,
    replyMode: provider === "feishu" ? ("streaming_card" as const) : ("assistant_changes" as const),
  };
  config.bots = [bot];
  // The continuation path requires the session to have a usable valid selection; the same binding method as BOT-E2E-BASIS-01.
  const view = createBotModelSelectionView();
  const selection = view.preferredSelection!;
  const broadcastEvents: string[] = [];
  const h = createBotsServiceHarness({
    config,
    modelSelectionService: {
      getView: async () => ({ ...view, effectiveSelection: selection }),
    },
    broadcastService: {
      send: async (message) => {
        const event = (message as { payload?: { event?: unknown } }).payload?.event;
        if (typeof event === "string") broadcastEvents.push(event);
      },
    },
  });
  h.sparkTaskService.getTaskModelSelection = async () => selection;
  // The task service stand-in replies by the CLI command ledger: a second submission of the same commandId returns duplicate, without opening a new turn.
  const admitted = new Set<string>();
  h.sparkTaskService.sendPrompt = async (params: Prompt) => {
    h.sendPromptCalls.push(params);
    const duplicate = admitted.has(params.traceId);
    admitted.add(params.traceId);
    return {
      commandId: params.traceId,
      status: duplicate ? "duplicate" : "accepted",
      revisionAtDecision: 1,
    };
  };
  let taskStatus = "running";
  h.sparkTaskService.getTaskSnapshot = async () => ({ meta: { status: taskStatus } });
  const replies: unknown[] = [];
  const send = async (
    providerMessageId: string,
    text: string,
    attachments?: InboundAttachments,
  ) => {
    replies.push(
      await h.service.handleInboundMessage({
        botId: bot.id,
        actor: {
          botId: bot.id,
          provider,
          providerUserId: bot.providerUserId!,
          chatType: "private",
          providerContextToken: "e2e-context",
          providerMessageId,
        },
        text,
        ...(attachments ? { attachments } : {}),
      }),
    );
  };
  const waitForPrompts = (count: number) =>
    browser.waitUntil(async () => h.sendPromptCalls.length >= count, {
      timeout: 10_000,
      timeoutMsg: `${provider} 私聊输入没有提交第 ${count} 次，回复：${JSON.stringify(replies)}`,
    });
  const traceIdAt = (index: number) => (h.sendPromptCalls[index] as Prompt).traceId;
  // While a turn the Bot started itself is not finished, a new private-chat message is rejected as "task running"; the online redelivery happens after that turn ends.
  const completeTurn = async (traceId: string) => {
    const emit = h.subscriptions[0]!.listener;
    const base = { taskId: TASK_ID, traceId, inputId: traceId };
    await emit({
      ...base,
      type: "task_run_started",
      startedAt: Date.now(),
      inputOrigin: "desktop",
    } as SparkStreamEvent);
    await emit({ ...base, type: "task_complete", stopReason: "end_turn" } as SparkStreamEvent);
  };
  return {
    h,
    requests,
    broadcastEvents,
    send,
    waitForPrompts,
    traceIdAt,
    completeTurn,
    setTaskStatus: (status: string) => {
      taskStatus = status;
    },
  };
}

describe("BOT-E2E-RD-01 private redelivery keeps one command id", () => {
  const originalFetch = globalThis.fetch;
  let harness: Harness | undefined;
  afterEach(async () => {
    await harness?.service.disposeAllAndWait();
    harness = undefined;
    globalThis.fetch = originalFetch;
  });

  for (const provider of ["feishu", "telegram", "weixin"] satisfies BotProvider[]) {
    it(`${provider}: an idle duplicate reuses the command id and settles typing and running state`, async () => {
      const fixture = await readBotSyntheticFixture("private-redelivery.json");
      assert.equal(fixture.caseId, "BOT-E2E-RD-01");
      const s = setupProvider(provider);
      harness = s.h;

      await s.send("e2e-message-a", `${fixture.promptMarker} A`);
      await s.waitForPrompts(1);
      await s.completeTurn(s.traceIdAt(0));
      s.setTaskStatus("completed");
      const deletesBefore = feishuReactionDeletes(s.requests);
      const eventsBefore = s.broadcastEvents.length;
      // Enter business handling directly, equivalent to a redelivery after the in-memory dedup expires or when the cursor was not committed.
      await s.send("e2e-message-a", `${fixture.promptMarker} A`);
      await s.waitForPrompts(2);
      assert.equal(s.traceIdAt(1), s.traceIdAt(0), "同一条消息重投必须复用同一个 commandId");

      // A duplicate opens no new turn and has no final-state event; the Bot must close out by itself from the CLI snapshot (idle).
      await browser.waitUntil(
        async () => s.broadcastEvents.slice(eventsBefore).includes("completed"),
        { timeout: 5_000, timeoutMsg: `${provider} duplicate 后没有向桌面广播 completed` },
      );
      if (provider === "feishu") {
        assert.ok(
          feishuReactionDeletes(s.requests) > deletesBefore,
          "飞书 duplicate 后必须删除 Typing reaction",
        );
      } else {
        const settled = typingRequests(s.requests).length;
        await sleep(TYPING_OBSERVE_MS);
        assert.equal(
          typingRequests(s.requests).length,
          settled,
          `${provider} duplicate 收口后仍在续发 Typing`,
        );
      }

      // The running marker is cleared: the next new message will not be rejected as "task running", and uses a new commandId.
      await s.send("e2e-message-b", `${fixture.promptMarker} B`);
      await s.waitForPrompts(3);
      assert.notEqual(s.traceIdAt(2), s.traceIdAt(0), "新消息必须使用新的 commandId");
    });

    it(`${provider}: a duplicate while the task still runs keeps typing until that run ends`, async () => {
      const fixture = await readBotSyntheticFixture("private-redelivery.json");
      const s = setupProvider(provider);
      harness = s.h;

      await s.send("e2e-message-a", `${fixture.promptMarker} A`);
      await s.waitForPrompts(1);
      await s.completeTurn(s.traceIdAt(0));
      // The Bot's own turn has ended, but other turns in the session are still executing (for example input queued on the desktop).
      s.setTaskStatus("running");
      const deletesBefore = feishuReactionDeletes(s.requests);
      const eventsBefore = s.broadcastEvents.length;
      await s.send("e2e-message-a", `${fixture.promptMarker} A`);
      await s.waitForPrompts(2);
      const typingAtDuplicate = typingRequests(s.requests).length;
      await sleep(TYPING_OBSERVE_MS);

      assert.ok(
        !s.broadcastEvents.slice(eventsBefore).includes("completed"),
        "任务仍在运行时不能广播 completed",
      );
      if (provider === "feishu") {
        assert.equal(feishuReactionDeletes(s.requests), deletesBefore, "不能误删运行中的 reaction");
      } else {
        assert.ok(
          typingRequests(s.requests).length > typingAtDuplicate,
          `${provider} 任务仍在运行时 Typing 被误停`,
        );
      }

      // After the turn being executed ends, clean up by the original final-state path.
      await s.completeTurn("e2e-other-running-turn");
      if (provider === "feishu") {
        assert.ok(feishuReactionDeletes(s.requests) > deletesBefore, "终态后必须删除 reaction");
      } else {
        const settled = typingRequests(s.requests).length;
        await sleep(TYPING_OBSERVE_MS);
        assert.equal(
          typingRequests(s.requests).length,
          settled,
          `${provider} 终态后仍在续发 Typing`,
        );
      }
    });
  }

  it("attachment inputs keep a random command id on the legacy send path", async () => {
    const fixture = await readBotSyntheticFixture("private-redelivery.json");
    const s = setupProvider("feishu");
    harness = s.h;
    const attachments: InboundAttachments = [
      {
        id: "e2e-redelivery-attachment",
        kind: "image",
        filename: "redelivery.png",
        mimeType: "image/png",
        dataBase64: PNG_BASE64,
      },
    ];
    await s.send("e2e-message-attachment", `${fixture.promptMarker} file`, attachments);
    await s.waitForPrompts(1);
    await s.completeTurn(s.traceIdAt(0));
    s.setTaskStatus("completed");
    await s.send("e2e-message-attachment", `${fixture.promptMarker} file`, attachments);
    await s.waitForPrompts(2);
    // The old session/send does not dedupe by inputId; a fixed ID has no protection, and would also make two turns share one inputId.
    assert.ok((s.h.sendPromptCalls[0] as Prompt).attachments?.length, "首次提交必须带附件");
    assert.notEqual(s.traceIdAt(1), s.traceIdAt(0), "附件输入必须保留随机 commandId");
  });
});
