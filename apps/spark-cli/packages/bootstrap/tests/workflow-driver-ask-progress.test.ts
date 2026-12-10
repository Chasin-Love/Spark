/**
 * driver -> engine progress reporting (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
 * "Progress within an ask"): exactly one `node-progress` per turn resolved, the turn number 1-based within an ask,
 * +1 on a nudge round, reset on an ask switch; the tool count shares a source with `usage-updated` and lands **before** the same turn usage.
 *
 * Walks the real pipeline (real driver + real AgentRuntime + scripted model), because what is verified is exactly the driver turn orchestration itself.
 * The lastTool derivation and the discipline of target clues are unit-tested in workflow-driver-tool-activity.test.ts.
 */

import { describe, expect, it } from "vitest";
import type { RunEvent } from "@spark/dynamic-workflow";
import { runDriverScript } from "./workflow-driver.helpers.js";

type ProgressEvent = Extract<RunEvent, { type: "node-progress" }>;

const progressOf = (events: RunEvent[]): ProgressEvent[] =>
  events.filter((e): e is ProgressEvent => e.type === "node-progress");

const TYPED_ASK_SCRIPT = [
  "interface Summary { title: string; points: string[]; }",
  'const worker = agent("worker", "You summarize repos.");',
  'const s = await worker.ask<Summary>("Summarize the repo");',
  "return s;",
].join("\n");

describe("workflow driver — node-progress", () => {
  it("一次 turn 一条，turn 从 1 起，且紧挨着排在 usage-updated 前面", async () => {
    const artifact = { title: "Repo", points: ["a"] };
    const { events } = await runDriverScript(TYPED_ASK_SCRIPT, {
      actorScripts: { "actor#1@1": [{ kind: "submit", result: artifact }] },
    });

    const progress = progressOf(events);
    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({
      instance: { siteId: "ask#1", ordinal: 1 },
      turn: 1,
      // This submit_result call is counted by the observation surface (the same counter as AskStats.toolCalls).
      toolCalls: 1,
      lastTool: { name: "submit_result" },
    });

    // Order is the contract: whoever reads the new usage has already read the progress that earned it.
    const index = events.findIndex((e) => e.type === "node-progress");
    expect(events[index + 1]?.type).toBe("usage-updated");
  });

  it("nudge 起的新一轮是第 2 个 turn（同一个 ask 内累加）", async () => {
    const valid = { title: "Repo", points: ["x"] };
    const { events } = await runDriverScript(TYPED_ASK_SCRIPT, {
      actorScripts: {
        "actor#1@1": [
          { kind: "text", text: "Here is the summary." },
          { kind: "submit", result: valid },
        ],
      },
    });

    const progress = progressOf(events);
    expect(progress.map((e) => e.turn)).toEqual([1, 2]);
    // The tool count accumulates across nudge rounds: round one called no tool, round two submit_result makes it 1.
    expect(progress.map((e) => e.toolCalls)).toEqual([0, 1]);
    expect(progress[0]).not.toHaveProperty("lastTool");
    expect(progress[1]?.lastTool).toMatchObject({ name: "submit_result" });
  });

  it("换 ask 归零：同一个子代理的第二个 ask 又从 turn 1 数起", async () => {
    const script = [
      'const worker = agent("worker");',
      'const a = await worker.ask("first");',
      'const b = await worker.ask("second");',
      "return `${a}/${b}`;",
    ].join("\n");

    const { settlement, events } = await runDriverScript(script, {
      actorScripts: {
        "actor#1@1": [
          { kind: "text", text: "A" },
          { kind: "text", text: "B" },
        ],
      },
    });

    expect(settlement).toEqual({ status: "completed", artifact: "A/B" });
    const progress = progressOf(events);
    expect(progress.map((e) => [e.instance.siteId, e.turn, e.toolCalls])).toEqual([
      ["ask#1", 1, 0],
      ["ask#2", 1, 0],
    ]);
  });
});
