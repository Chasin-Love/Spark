import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  createProjectId,
  createRootTraceContext,
  createSessionId,
  ModelErrorCode,
  type ModelInputMessage,
  type ModelRequest,
  type RuntimeInputPresentation,
} from "@spark/contracts";
import { createSqliteSessionStore } from "../../adapters/src/storage/session-store/sqlite-session-store.js";
import {
  TOTAL_TOKENS_SYSTEM_LINE,
  formatTotalTokensReminder,
} from "../src/context/total-tokens.js";
import { createSubagentContextBuilder } from "../src/subagent/context-builder.js";
import type { AgentRuntimeInternal } from "../src/runtime/internal.js";
import {
  consumeTotalTokensBudget,
  createTotalTokensBudgetState,
  decideTotalTokensReminder,
  reanchorTotalTokensBudget,
  rollOverTotalTokensBudget,
} from "../src/runtime/helpers/total-tokens-budget.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";

// The switch is off by default, and is read once from runtimeConfig.totalTokensReminder.enabled when each runtime is created.
// This file turns it on by default when a new runtime is created; undefined means no config is passed, to verify that the default is off.
const reminderSwitch: { enabled: boolean | undefined } = { enabled: true };

beforeEach(() => {
  reminderSwitch.enabled = true;
});

function reminderConfig(): { totalTokensReminder?: { enabled: boolean } } {
  return reminderSwitch.enabled === undefined
    ? {}
    : { totalTokensReminder: { enabled: reminderSwitch.enabled } };
}

const SUMMARY_MARKER = "create a detailed summary";
const REMINDER_PATTERN = /<total_tokens>(\d+) tokens left<\/total_tokens>/g;
// With the switch off, the default system's dynamic section ends with the `# Memory, notes and feedback` section.
const DEFAULT_SYSTEM_END = "work from the context, not intermediate files.";

/** One main-loop response: it ends in a tool call or text, and usage decides the value of the next reminder.*/
interface ScriptStep {
  input: number;
  output: number;
  tool?: boolean;
  /** This request first reports context overflow, triggering reactive compaction and then retrying the same step.*/
  exceed?: boolean;
  /** Cache read/write amounts. input already includes both (the same accounting as the adapter's inputTokens).*/
  cacheRead?: number;
  cacheWrite?: number;
  /** The guide sent in before this response returns; one without a presentation calls steerTurn directly like the mailbox.*/
  guides?: { input: string; inputPresentation?: RuntimeInputPresentation }[];
}

function contentText(content: ModelInputMessage["content"]): string {
  return typeof content === "string" ? content : JSON.stringify(content);
}

/** All reminder values that appear in the non-leading system part of the request, in order of appearance.*/
function reminderValues(request: ModelRequest): number[] {
  const firstNonSystem = request.messages.findIndex((message) => message.role !== "system");
  const body = request.messages
    .slice(firstNonSystem)
    .map((message) => contentText(message.content))
    .join("\n");
  return [...body.matchAll(REMINDER_PATTERN)].map((match) => Number(match[1]));
}

function leadingSystemText(request: ModelRequest): string {
  const firstNonSystem = request.messages.findIndex((message) => message.role !== "system");
  return request.messages
    .slice(0, firstNonSystem)
    .map((message) => contentText(message.content))
    .join("");
}

/**
 * A new turn started by a background notification: the first request does not collect, and it collects after the tool batch but does not restart the count.
 * A real user message cancels rolled and the old anchor together; only such a turn can observe the state of the counter itself.
 */
function runNotificationTurn(runtime: ReturnType<typeof createTestAgentRuntime>) {
  return runtime.executeTurn("<task-notification>background done</task-notification>", undefined, {
    inputSource: "background_task",
    inputVisibility: "model-only",
    inputPresentation: "task_notification",
  });
}

async function fixture(
  options: {
    mcs?: boolean;
    taskType?: "subagent_child" | "workflow_child";
    /** Small context window: auto compaction triggers when the context approaches 50000.*/
    smallWindow?: boolean;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "total-tokens-reminder-"));
  const dbPath = join(root, "session.sqlite");
  let store = await createSqliteSessionStore({ dbPath });
  const sessionId = createSessionId("total-tokens-reminder");
  const mainRequests: ModelRequest[] = [];
  const summaryRequests: ModelRequest[] = [];
  const script: ScriptStep[] = [];
  const runtimes: ReturnType<typeof createTestAgentRuntime>[] = [];
  onTestFinished(async () => {
    for (const runtime of runtimes) await runtime.closeBrowserSession();
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  await store.createSession({
    id: sessionId,
    projectID: createProjectId("test"),
    slug: "test",
    title: "test",
    directory: root,
    version: "test",
  });
  let toolCallIndex = 0;
  const modelFactory = createTestModelFactory({
    properties: { supportsMidConversationSystem: options.mcs === true },
    async generateText(request) {
      if (JSON.stringify(request.messages).includes(SUMMARY_MARKER)) {
        summaryRequests.push(request);
        return { text: "<summary>Continue the task.</summary>", finishReason: "stop", usage: {} };
      }
      mainRequests.push(request);
      const step = script[0];
      if (!step) throw new Error("script exhausted");
      if (step.exceed) {
        step.exceed = false;
        throw Object.assign(new Error("provider context window exceeded"), {
          code: ModelErrorCode.ModelContextExceeded,
        });
      }
      script.shift();
      const runtime = runtimes.at(-1)!;
      for (const guide of step.guides ?? []) {
        const queued = await runtime.steerTurn({
          delivery: "guide",
          expectedTurnId: runtime.getActiveTurnInfo()?.turnId,
          ...guide,
        });
        expect(queued.kind).toBe("queued");
      }
      const usage = {
        inputTokens: step.input,
        outputTokens: step.output,
        totalTokens: step.input + step.output,
        ...(step.cacheRead !== undefined ? { cacheReadTokens: step.cacheRead } : {}),
        ...(step.cacheWrite !== undefined ? { cacheWriteTokens: step.cacheWrite } : {}),
      };
      if (!step.tool) return { text: "done", finishReason: "stop", usage };
      toolCallIndex += 1;
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [{ id: `inspect-${toolCallIndex}`, name: "Inspect", input: {} }],
        usage,
      };
    },
  });
  const makeRuntime = () => {
    const registry = createToolRegistry();
    registry.register({
      inputSchema: {},
      metadata: {
        name: "Inspect",
        concurrentSafe: true,
        destructive: false,
        needsApproval: false,
        readOnly: true,
        riskLevel: "low",
        sideEffectScope: "none",
      },
      handler: async () => "ok",
    });
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "yolo",
        maxTurns: 30,
        modelStreaming: "off",
        taskType: options.taskType,
        titleGeneration: { enabled: false },
        workspacePath: root,
        ...reminderConfig(),
        ...(options.smallWindow
          ? {
              compact: { bufferTokens: 10, contextWindow: 50_000, summaryReserveTokens: 0 },
              maxOutputTokens: 1,
            }
          : {}),
      },
      {
        eventStore: createTestSessionEventStore(),
        modelFactory,
        sessionStore: store,
        toolRegistry: registry,
      },
    );
    runtimes.push(runtime);
    return { runtime, internal: runtime as unknown as AgentRuntimeInternal };
  };
  return {
    ...makeRuntime(),
    mainRequests,
    summaryRequests,
    script(...steps: ScriptStep[]) {
      script.push(...steps);
    },
    async reopen() {
      store.close();
      store = await createSqliteSessionStore({ dbPath });
      const next = makeRuntime();
      await next.runtime.resumeFromStore();
      return next;
    },
  };
}

describe("total-tokens budget math", () => {
  it("formats the fixed budget line", () => {
    expect(TOTAL_TOKENS_SYSTEM_LINE).toBe("<total_tokens>15000000 tokens left</total_tokens>");
    expect(formatTotalTokensReminder(14998995)).toBe(
      "<total_tokens>14998995 tokens left</total_tokens>",
    );
  });

  it("counts growth since the anchor, adds rollovers, never goes up and stops at zero", () => {
    let state = reanchorTotalTokensBudget(createTotalTokensBudgetState(), 40_000);
    let step = consumeTotalTokensBudget(state, 40_000);
    expect(step.remaining).toBe(15_000_000);
    step = consumeTotalTokensBudget(step.state, 52_000);
    expect(step.remaining).toBe(14_988_000);
    // When the context gets smaller (for example microcompact) the value does not rise again.
    step = consumeTotalTokensBudget(step.state, 30_000);
    expect(step.remaining).toBe(14_988_000);
    state = rollOverTotalTokensBudget(step.state, 180_000);
    step = consumeTotalTokensBudget(state, 30_000);
    expect(step.remaining).toBe(15_000_000 - (180_000 + 30_000 - 40_000));
    step = consumeTotalTokensBudget(reanchorTotalTokensBudget(step.state, 30_000), 30_000);
    expect(step.remaining).toBe(15_000_000);
    expect(consumeTotalTokensBudget(createTotalTokensBudgetState(), 16_000_000).remaining).toBe(0);
  });

  it.each([
    ["turn_input", true, true, { emit: true, reanchor: true }],
    ["turn_input", true, false, { emit: false, reanchor: false }],
    ["turn_input", false, true, { emit: false, reanchor: false }],
    ["tool_batch", true, false, { emit: true, reanchor: false }],
    ["tool_batch", false, false, { emit: true, reanchor: false }],
    ["text_guide", true, true, { emit: true, reanchor: true }],
    ["text_guide", true, false, { emit: true, reanchor: false }],
    ["text_guide", false, true, { emit: true, reanchor: false }],
  ] as const)(
    "decides reason=%s main=%s fromUser=%s",
    (reason, mainSession, fromUser, expected) => {
      expect(decideTotalTokensReminder({ reason, mainSession, fromUser })).toEqual(expected);
    },
  );
});

describe("total-tokens reminder in the turn loop", () => {
  it.each([{ mcs: false }, { mcs: true }])(
    "counts down within a turn, re-anchors on the next prompt and replays after resume %j",
    async ({ mcs }) => {
      const f = await fixture({ mcs });
      f.script(
        { input: 1000, output: 5, tool: true },
        { input: 2400, output: 7, tool: true },
        { input: 2600, output: 9 },
      );
      await f.runtime.executeTurn("first prompt");
      expect(f.mainRequests.map(reminderValues)).toEqual([
        [15_000_000],
        [15_000_000, 14_998_995],
        [15_000_000, 14_998_995, 14_997_593],
      ]);
      expect(
        leadingSystemText(f.mainRequests[0]!).endsWith(`\n\n${TOTAL_TOKENS_SYSTEM_LINE}`),
      ).toBe(true);
      if (mcs) {
        // Under MCS the reminder of the first request is merged into the same system message in the conversation, ordered before the date.
        const request = f.mainRequests[0]!;
        const firstNonSystem = request.messages.findIndex((message) => message.role !== "system");
        const merged = request.messages
          .slice(firstNonSystem)
          .find(
            (message) =>
              message.role === "system" &&
              contentText(message.content).includes(TOTAL_TOKENS_SYSTEM_LINE),
          );
        expect(contentText(merged!.content)).toContain(
          `${TOTAL_TOKENS_SYSTEM_LINE}\n\nToday's date is`,
        );
      }

      // The next real user message starts from the last response of the previous turn (2609).
      f.script({ input: 3000, output: 10, tool: true }, { input: 3100, output: 3 });
      await f.runtime.executeTurn("second prompt");
      expect(f.mainRequests.slice(3).map(reminderValues)).toEqual([
        [15_000_000, 14_998_995, 14_997_593, 15_000_000],
        [15_000_000, 14_998_995, 14_997_593, 15_000_000, 14_999_599],
      ]);

      // Cold resume: reminders already sent are replayed as is; the counter starts from zero, and the next real message counts from the persisted usage (3103).
      const cold = await f.reopen();
      f.script({ input: 3200, output: 4, tool: true }, { input: 3300, output: 1 });
      await cold.runtime.executeTurn("after resume");
      const resumed = f.mainRequests.slice(5).map(reminderValues);
      expect(resumed).toEqual([
        [15_000_000, 14_998_995, 14_997_593, 15_000_000, 14_999_599, 15_000_000],
        [15_000_000, 14_998_995, 14_997_593, 15_000_000, 14_999_599, 15_000_000, 14_999_899],
      ]);
    },
  );

  it("adds the pre-compaction context on reactive compaction and adds no reminder to the retry", async () => {
    const f = await fixture();
    // The first turn leaves history that can be summarized; the request after the second turn's tool batch exceeds the limit.
    f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 5 });
    await f.runtime.executeTurn("build history");
    f.script(
      { input: 1300, output: 5, tool: true },
      { input: 500, output: 5, tool: true, exceed: true },
      { input: 600, output: 2 },
    );
    await f.runtime.executeTurn("compact during the turn");
    expect(f.summaryRequests).toHaveLength(1);
    const values = f.mainRequests.slice(2).map(reminderValues);
    // The turn starts counting from 1105; after the tool batch 1305 - 1105 = 200.
    expect(values[0]!.at(-1)).toBe(15_000_000);
    expect(values[1]!.at(-1)).toBe(14_999_800);
    // The summary request produces no new reminder: it contains only the history being summarized, and the one just collected before the overflow is in the retained tail.
    expect(reminderValues(f.summaryRequests[0]!)).toEqual(values[1]!.slice(0, -1));
    // The retry after compaction does not collect: the last one is still the one collected before compaction, and there is only one.
    expect(values[2]!.at(-1)).toBe(14_999_800);
    expect(values[2]!.filter((value) => value === 14_999_800)).toHaveLength(1);
    // The next tool batch: rolled 1305 + current 505 - anchor 1105 = 705.
    expect(values[3]!.at(-1)).toBe(15_000_000 - 705);
  });

  it("adds the pre-compaction context on auto compaction after a tool batch", async () => {
    const f = await fixture({ smallWindow: true });
    f.script({ input: 1000, output: 5 });
    await f.runtime.executeTurn("build history");
    f.script(
      { input: 1200, output: 5, tool: true },
      // After this response the context reaches 49995, and auto compaction triggers before the next request.
      { input: 49_990, output: 5, tool: true },
      { input: 600, output: 5, tool: true },
      { input: 700, output: 1 },
    );
    await f.runtime.executeTurn("compact during the turn");
    expect(f.summaryRequests).toHaveLength(1);
    const values = f.mainRequests.slice(1).map(reminderValues);
    // The turn starts counting from 1005; after the first tool batch 1205 - 1005 = 200.
    expect(values[0]!.at(-1)).toBe(15_000_000);
    expect(values[1]!.at(-1)).toBe(15_000_000 - 200);
    // The one collected before compaction falls in the retained tail: the summary request contains only the history being summarized, so it does not contain it and adds nothing new;
    // the first request after compaction adds nothing new either.
    expect(reminderValues(f.summaryRequests[0]!)).toEqual(values[1]);
    expect(values[2]!.at(-1)).toBe(15_000_000 - 48_990);
    expect(values[2]!.filter((value) => value === 15_000_000 - 48_990)).toHaveLength(1);
    // The next tool batch: rolled 49995 + current 605 - anchor 1005 = 49595; without accumulation it would still stay at 48990.
    expect(values[3]!.at(-1)).toBe(15_000_000 - 49_595);
  });

  it("does not add the context of a manual compaction", async () => {
    const f = await fixture();
    f.script({ input: 1000, output: 5, tool: true }, { input: 1200, output: 5 });
    await f.runtime.executeTurn("before manual compaction");
    const result = await f.internal.compactActiveConversation(
      undefined,
      createRootTraceContext(),
      [],
      {},
    );
    expect(result.outcome).toBe("compacted");
    // A notification turn does not restart the count, and the counter keeps the first turn's anchor 0 and used 1005.
    f.script({ input: 3000, output: 5, tool: true }, { input: 3100, output: 1 });
    await runNotificationTurn(f.runtime);
    const notification = f.mainRequests.slice(2, 4).map(reminderValues);
    expect(notification[0]).toEqual([]);
    // Not accumulated: used = max(1005, 0 + 3005 - 0) = 3005; if manual compaction had accumulated 1205, it would be 4210.
    expect(notification[1]).toEqual([15_000_000 - 3005]);

    // The next real message restarts counting, starting from the notification turn's last response (3101).
    f.script({ input: 3300, output: 4, tool: true }, { input: 3400, output: 1 });
    await f.runtime.executeTurn("after manual compaction");
    const values = f.mainRequests.slice(4).map(reminderValues);
    expect(values[0]!.at(-1)).toBe(15_000_000);
    expect(values[1]!.at(-1)).toBe(15_000_000 - 203);
  });

  it("resets the counter when the same runtime resumes again", async () => {
    const f = await fixture();
    f.script({ input: 1000, output: 5 });
    await f.runtime.executeTurn("first prompt");
    // The second real message moves the anchor to 1005.
    f.script({ input: 2000, output: 5 });
    await f.runtime.executeTurn("second prompt");
    // bootstrap reuses the same runtime and resumes again; resuming is equivalent to a new session start.
    await f.runtime.resumeFromStore();
    f.script({ input: 3000, output: 5, tool: true }, { input: 3100, output: 1 });
    await runNotificationTurn(f.runtime);
    const notification = f.mainRequests.slice(2).map(reminderValues);
    expect(notification[0]!.at(-1)).toBe(15_000_000);
    // After clearing it counts from 0: used = 3005; if the pre-resume anchor 1005 were kept, it would be 2000.
    expect(notification[1]!.at(-1)).toBe(15_000_000 - 3005);
  });

  it("gives a goal continuation no reminder on its first request and keeps the anchor", async () => {
    const f = await fixture();
    f.script({ input: 1000, output: 5 });
    await f.runtime.executeTurn("set the goal");
    f.script({ input: 2000, output: 5, tool: true }, { input: 2100, output: 1 });
    await f.runtime.executeTurn("continue the goal", undefined, {
      inputSource: "goal-continuation",
      inputVisibility: "model-only",
    });
    const values = f.mainRequests.slice(1).map(reminderValues);
    // The first request carries only the reminder from the previous turn.
    expect(values[0]).toEqual([15_000_000]);
    // No restart: the anchor is still 0 and used = 2005; restarting would give 2005 - 1005 = 1000.
    expect(values[1]).toEqual([15_000_000, 15_000_000 - 2005]);
  });

  it.each([
    { name: "a session mailbox guide", guides: [{ input: "mailbox note" }], reanchor: false },
    {
      name: "a user guide",
      guides: [{ input: "user note", inputPresentation: "user_steer" as const }],
      reanchor: true,
    },
    {
      name: "a mailbox guide drained with a user guide",
      guides: [
        { input: "mailbox note" },
        { input: "user note", inputPresentation: "user_steer" as const },
      ],
      reanchor: true,
    },
  ])("re-anchors after a text-only reply only for a user guide: $name", async (testCase) => {
    const f = await fixture();
    f.script({ input: 1000, output: 5, guides: testCase.guides }, { input: 1100, output: 2 });
    await f.runtime.executeTurn("first prompt");
    // The turn starts counting from 0; after a text-only reply the context is 1005, and without restarting used = 1005.
    expect(f.mainRequests.map(reminderValues)).toEqual([
      [15_000_000],
      [15_000_000, testCase.reanchor ? 15_000_000 : 15_000_000 - 1005],
    ]);
  });

  it("counts cache tokens once because the input already includes them", async () => {
    const f = await fixture();
    f.script(
      { input: 1000, output: 5, tool: true, cacheRead: 800, cacheWrite: 100 },
      { input: 1100, output: 2 },
    );
    await f.runtime.executeTurn("cached prompt");
    // The context is input + output = 1005; adding one more cache read/write would make it 1905.
    expect(f.mainRequests.map(reminderValues)).toEqual([
      [15_000_000],
      [15_000_000, 15_000_000 - 1005],
    ]);
  });

  it("gives a subagent no reminder on its first request and counts its whole context", async () => {
    const f = await fixture({ taskType: "subagent_child" });
    f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 2 });
    await f.runtime.executeTurn("child task");
    expect(f.mainRequests.map(reminderValues)).toEqual([[], [14_998_995]]);
  });

  it("keeps the budget line for a workflow child and never re-anchors it", async () => {
    const f = await fixture({ taskType: "workflow_child" });
    f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 2 });
    await f.runtime.executeTurn("workflow step");
    expect(leadingSystemText(f.mainRequests[0]!).endsWith(`\n\n${TOTAL_TOKENS_SYSTEM_LINE}`)).toBe(
      true,
    );
    expect(f.mainRequests.map(reminderValues)).toEqual([[], [14_998_995]]);
  });
});

describe("total-tokens system line", () => {
  it("ends the subagent system prompt after the notes", () => {
    const built = createSubagentContextBuilder({
      agentPrompt: "You are a file search specialist.",
      envInfo: {
        cwd: "/Users/dev/project",
        platform: "darwin",
        shell: "zsh",
        osVersion: "Darwin 24.3.0",
        nodeVersion: "24.14.0",
        isGitRepository: false,
      },
      totalTokensReminder: true,
    }).build();
    const tail = String(built.systemMessages.at(-1)?.content);
    expect(tail.endsWith(`this note is about report files.)\n\n${TOTAL_TOKENS_SYSTEM_LINE}`)).toBe(
      true,
    );
  });
});

/** Remove cache breakpoints: a breakpoint is marked only on the latest message and moves with new requests, so it is not message content.*/
function withoutCacheControl(messages: ModelInputMessage[]): ModelInputMessage[] {
  return messages.map(({ cacheControl: _cacheControl, ...message }) => message);
}

function hasTotalTokensText(request: ModelRequest): boolean {
  return JSON.stringify(request.messages).includes("<total_tokens>");
}

describe("total-tokens reminder off by default", () => {
  beforeEach(() => {
    // No config passed: the default is off.
    reminderSwitch.enabled = undefined;
  });

  it.each([{ mcs: false }, { mcs: true }])(
    "adds no budget line and no reminder to a main session, also after resume %j",
    async ({ mcs }) => {
      const f = await fixture({ mcs });
      f.script(
        { input: 1000, output: 5, tool: true },
        { input: 2400, output: 7, tool: true },
        { input: 2600, output: 9 },
      );
      await f.runtime.executeTurn("first prompt");
      f.script({ input: 3000, output: 10, tool: true }, { input: 3100, output: 3 });
      await f.runtime.executeTurn("second prompt");
      const cold = await f.reopen();
      f.script({ input: 3200, output: 4, tool: true }, { input: 3300, output: 1 });
      await cold.runtime.executeTurn("after resume");

      expect(f.mainRequests).toHaveLength(7);
      for (const request of f.mainRequests) {
        expect(hasTotalTokensText(request)).toBe(false);
        expect(leadingSystemText(request).endsWith(DEFAULT_SYSTEM_END)).toBe(true);
      }
    },
  );

  it.each(["subagent_child", "workflow_child"] as const)(
    "adds no budget line and no reminder to a %s",
    async (taskType) => {
      const f = await fixture({ taskType });
      f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 2 });
      await f.runtime.executeTurn("child task");
      expect(f.mainRequests).toHaveLength(2);
      for (const request of f.mainRequests) expect(hasTotalTokensText(request)).toBe(false);
    },
  );

  it("ends the subagent system prompt with the notes", () => {
    const built = createSubagentContextBuilder({
      agentPrompt: "You are a file search specialist.",
      envInfo: {
        cwd: "/Users/dev/project",
        platform: "darwin",
        shell: "zsh",
        osVersion: "Darwin 24.3.0",
        nodeVersion: "24.14.0",
        isGitRepository: false,
      },
    }).build();
    const tail = String(built.systemMessages.at(-1)?.content);
    expect(tail.endsWith("this note is about report files.)")).toBe(true);
    expect(JSON.stringify(built.systemMessages)).not.toContain("<total_tokens>");
  });

  it("replays stored reminders unchanged and keeps the snapshot line until the next compaction", async () => {
    // A session written while the switch was on: the reminder is persisted, and the prompt snapshot carries the budget line.
    reminderSwitch.enabled = true;
    const f = await fixture();
    f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 2 });
    await f.runtime.executeTurn("written while on");
    const lastLive = f.mainRequests.at(-1)!;
    expect(reminderValues(lastLive)).toEqual([15_000_000, 14_998_995]);

    reminderSwitch.enabled = false;
    const cold = await f.reopen();
    f.script({ input: 1200, output: 5, tool: true }, { input: 1300, output: 2 });
    await cold.runtime.executeTurn("after the switch is off");
    const resumed = f.mainRequests.slice(2);
    // Reminders already sent are replayed at the original position and in the original bytes with no additions; messages already sent are only appended to.
    for (const request of resumed) {
      expect(reminderValues(request)).toEqual([15_000_000, 14_998_995]);
      expect(withoutCacheControl(request.messages.slice(0, lastLive.messages.length))).toEqual(
        withoutCacheControl(lastLive.messages),
      );
      // The budget line recorded in the snapshot is kept until the next compaction, and the system bytes are unchanged.
      expect(leadingSystemText(request)).toBe(leadingSystemText(lastLive));
    }

    const result = await cold.internal.compactActiveConversation(
      undefined,
      createRootTraceContext(),
      [],
      {},
    );
    expect(result.outcome).toBe("compacted");
    f.script({ input: 1400, output: 5, tool: true }, { input: 1500, output: 2 });
    await cold.runtime.executeTurn("after compaction");
    for (const request of f.mainRequests.slice(4)) {
      expect(leadingSystemText(request)).not.toContain("<total_tokens>");
      expect(leadingSystemText(request).endsWith(DEFAULT_SYSTEM_END)).toBe(true);
      expect(reminderValues(request)).toEqual([]);
    }
  });
});

describe("total-tokens reminder value per runtime", () => {
  it("keeps a snapshot without the line when turned on at resume and adds the line after compaction", async () => {
    // A session written while it was off: no reminders, and the prompt snapshot has no budget line.
    reminderSwitch.enabled = false;
    const f = await fixture();
    f.script({ input: 1000, output: 5, tool: true }, { input: 1100, output: 2 });
    await f.runtime.executeTurn("written while off");
    const lastLive = f.mainRequests.at(-1)!;
    expect(hasTotalTokensText(lastLive)).toBe(false);

    reminderSwitch.enabled = true;
    const cold = await f.reopen();
    f.script({ input: 1200, output: 5, tool: true }, { input: 1300, output: 2 });
    await cold.runtime.executeTurn("after the switch is on");
    const resumed = f.mainRequests.slice(2);
    // The countdown reminder is collected by the current value: a real message starts from the persisted usage (1102), and after the tool batch used = 1205 - 1102.
    expect(resumed.map(reminderValues)).toEqual([[15_000_000], [15_000_000, 14_999_897]]);
    for (const request of resumed) {
      // system is sent in the snapshot's original bytes with no budget line added; messages already sent are only appended to.
      expect(leadingSystemText(request)).toBe(leadingSystemText(lastLive));
      expect(withoutCacheControl(request.messages.slice(0, lastLive.messages.length))).toEqual(
        withoutCacheControl(lastLive.messages),
      );
    }

    const result = await cold.internal.compactActiveConversation(
      undefined,
      createRootTraceContext(),
      [],
      {},
    );
    expect(result.outcome).toBe("compacted");
    f.script({ input: 1400, output: 5 });
    await cold.runtime.executeTurn("after compaction");
    // Compaction clears the snapshot, and the rebuilt system ends with the budget line.
    const afterCompaction = f.mainRequests.at(-1)!;
    expect(leadingSystemText(afterCompaction).endsWith(`\n\n${TOTAL_TOKENS_SYSTEM_LINE}`)).toBe(
      true,
    );
    expect(reminderValues(afterCompaction).at(-1)).toBe(15_000_000);
  });

  it.each([true, false])("a subagent follows the parent runtime value %s", async (enabled) => {
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    const childRequests: ModelRequest[] = [];
    let parentCalls = 0;
    const runtime = createTestAgentRuntime(
      createSessionId(`total-tokens-child-${enabled}`),
      {
        mode: "yolo",
        workingDirectory: "/workspace/project",
        totalTokensReminder: { enabled },
        subagents: {
          profiles: [
            {
              name: "count-child",
              description: "Counts.",
              source: "project",
              systemPrompt: "Count as asked.",
              tools: ["Read"],
            },
          ],
        },
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: createRecordingSubagentSessionStore(),
        modelFactory: createTestModelFactory({
          async generateText(request) {
            if (!(request.tools ?? []).some((tool) => tool.name === "Agent")) {
              childRequests.push(request);
              return { text: "child done", finishReason: "stop", usage };
            }
            parentCalls += 1;
            if (parentCalls > 1) return { text: "parent done", finishReason: "stop", usage };
            return {
              text: "",
              finishReason: "tool-calls",
              toolCalls: [
                {
                  id: "call_child",
                  name: "Agent",
                  input: {
                    description: "Count",
                    prompt: "Count to three.",
                    subagent_type: "count-child",
                    run_in_background: false,
                  },
                },
              ],
              usage,
            };
          },
        }),
      },
    );
    onTestFinished(async () => {
      await runtime.closeBrowserSession();
    });
    await runtime.executeTurn("count");
    expect(childRequests).toHaveLength(1);
    expect(leadingSystemText(childRequests[0]!).includes(TOTAL_TOKENS_SYSTEM_LINE)).toBe(enabled);
  });
});
