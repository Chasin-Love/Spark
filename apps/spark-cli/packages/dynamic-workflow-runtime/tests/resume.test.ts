/**
 * Resume e2e: first run the script to completion and land a journal; then rerun with a **brand-new child process** + the same journal + a
 * driver on which "any startAsk is a failure" - it must complete as pure replay, zero driver dispatches (journal-hit short-circuit).
 * See "Resume" and "Journal-write timing" in docs/execution-engine.md.
 */

import { describe, expect, it } from "vitest";
import { InMemoryJournalStore } from "@spark/dynamic-workflow";
import { runScript } from "./helpers.js";

const RUN = "run";

const SCRIPT = [
  "interface Verdict { approved: boolean; reason: string; }",
  'const paths = await files.glob("src/**/*.ts");',
  "const verdicts = await Promise.all(",
  // Per-element naming: each element in a fan-out is a new actor; sharing one static name hits the runtime
  // DuplicateActorName (compile time has the 9005 fan-out clause separately, see analysis/actor-names.ts).
  '  paths.map((p) => agent(`reviewer-${p}`).ask<Verdict>(`Review ${p}`)),',
  ");",
  'const lead = agent("lead");',
  "const summary = await lead.ask(`Reviewed ${paths.length} files`);",
  "return { reviewed: paths.length, summary, rejected: verdicts.filter((v) => !v.approved).length };",
].join("\n");

describe("e2e — resume by pure replay", () => {
  it("re-runs over a populated journal with a fresh child and zero driver dispatches", async () => {
    const paths = ["src/a.ts", "src/b.ts"];
    const journal = new InMemoryJournalStore();

    // First pass: live execution, landing the journal.
    const first = await runScript(SCRIPT, {
      journal,
      worldReads: () => paths,
      asks: {
        "ask#1": ({ message }) => ({
          type: "submit",
          payload: { approved: !message.instructions.includes("src/b.ts"), reason: "r" },
        }),
        "ask#2": () => ({ type: "text", finalText: "all reviewed" }),
      },
    });
    expect(first.settlement).toEqual({
      status: "completed",
      artifact: { reviewed: 2, summary: "all reviewed", rejected: 1 },
    });
    expect(first.driver.startAskCount()).toBe(3); // 2 review + 1 summary

    // Second pass: brand-new child process + the same journal; any live effect from the driver is a failure (pure replay expected).
    const second = await runScript(SCRIPT, {
      journal,
      worldReads: () => {
        throw new Error("resume 不应触发 world-read（应 journal 命中）");
      },
      onStartAsk: (instance) => {
        throw new Error(`resume 不应 startAsk：${instance.siteId}@${instance.ordinal}`);
      },
    });

    // Byte-identical artifact, and zero dispatches.
    expect(second.settlement).toEqual(first.settlement);
    expect(second.driver.startAskCount()).toBe(0);
    expect(second.driver.sessionCreations).toHaveLength(0);
    // A replay hit surfaces as a cached settlement event.
    const cached = second.driver.eventsOfType("node-settled").filter((e) => e.cached === true);
    expect(cached.length).toBeGreaterThanOrEqual(3);
  });

  it("keeps the first run's journaled node results intact on resume", async () => {
    const journal = new InMemoryJournalStore();
    await runScript(SCRIPT, {
      journal,
      worldReads: () => ["only.ts"],
      asks: {
        "ask#1": () => ({ type: "submit", payload: { approved: true, reason: "clean" } }),
        "ask#2": () => ({ type: "text", finalText: "done" }),
      },
    });
    const node = journal.getNode(RUN, "ask#1", 1);
    expect(node?.result).toEqual({ approved: true, reason: "clean" });

    await runScript(SCRIPT, {
      journal,
      worldReads: () => {
        throw new Error("no world-read on resume");
      },
      onStartAsk: () => {
        throw new Error("no dispatch on resume");
      },
    });
    // Node results are unchanged after resume.
    expect(journal.getNode(RUN, "ask#1", 1)?.result).toEqual({ approved: true, reason: "clean" });
  });

  it("re-dispatches the interrupted ask on a re-created actor session after a cancel", async () => {
    // The end-to-end shape of the cancel & resume feature: the first pass is cancelled mid-execution of ask#2 (journal keeps the running record +
    // actor with sessionId); the second pass must (a) short-circuit ask#1, (b) **rebuild** the actor session through the driver,
    // (c) re-dispatch ask#2 and run it through. Assertion (b) is this case’s reason to exist: if registerActor short-circuited
    // the session from the journal, the production driver’s sessions map would be empty, and re-dispatch on a real driver would fail with "unknown session".
    const TWO_ASKS = [
      'const worker = agent("worker");',
      'const first = await worker.ask("first task");',
      "const second = await worker.ask(`second after ${first}`);",
      "return { first, second };",
    ].join("\n");

    const journal = new InMemoryJournalStore();
    const controller = new AbortController();

    // First pass: ask#1 completes; the whole run is cancelled the moment ask#2 dispatches.
    const first = await runScript(TWO_ASKS, {
      journal,
      signal: controller.signal,
      asks: { "ask#1": () => ({ type: "text", finalText: "R1" }) },
      onStartAsk: (instance) => {
        if (instance.siteId === "ask#2") controller.abort();
      },
    });
    expect(first.settlement).toEqual({ status: "stopped", reason: "user" });
    expect(journal.getNode(RUN, "ask#1", 1)?.status).toBe("completed");
    expect(journal.getNode(RUN, "ask#2", 1)?.status).toBe("running"); // Admission record preserved
    expect(journal.getActor(RUN, "actor#1", 1)?.sessionId).toBeDefined();

    // Second pass: resume from the same journal.
    const second = await runScript(TWO_ASKS, {
      journal,
      asks: { "ask#2": () => ({ type: "text", finalText: "R2" }) },
      onStartAsk: (instance) => {
        if (instance.siteId !== "ask#2") {
          throw new Error(`只允许重派发 ask#2，收到 ${instance.siteId}@${instance.ordinal}`);
        }
      },
    });
    expect(second.settlement).toEqual({
      status: "completed",
      artifact: { first: "R1", second: "R2" },
    });
    // ask#1 short-circuits (zero dispatch), ask#2 is re-dispatched exactly once.
    expect(second.driver.startAskCount()).toBe(1);
    // The session is rebuilt through the driver - not a bare reference short-circuited out of the journal.
    expect(second.driver.sessionCreations).toEqual([{ siteId: "actor#1", ordinal: 1 }]);
  });
});

/**
 * Fan-out branches `report` after the await: those reports land in the store in **completion order**. This end-to-end
 * case runs the accident on a real sandbox child process - the first review goes through a repair round, so it settles **later**
 * than the second, and report#1@1 in the journal is the second file. Resume must release hits in the recorded settle order,
 * otherwise the first branch’s continuation runs first, report#1@1 gets the other branch’s item, and the run dies with InputHashMismatch.
 * See "Replaying the settle order" in docs/execution-engine.md.
 */
describe("e2e — resume of a fan-out that reports after the join", () => {
  const FAN_OUT = [
    "interface Verdict { approved: boolean; reason: string; }",
    'const paths = await files.glob("src/**/*.ts");',
    "const verdicts = await Promise.all(",
    "  paths.map(async (p) => {",
    "    const v = await agent(`reviewer-${p}`).ask<Verdict>(`Review ${p}`);",
    "    report({ path: p, approved: v.approved });",
    "    return v;",
    "  }),",
    ");",
    "return { reviewed: verdicts.length };",
  ].join("\n");

  const PATHS = ["src/a.ts", "src/b.ts"];

  it("resumes without an InputHashMismatch and never re-reports an item", async () => {
    const journal = new InMemoryJournalStore();

    // First pass: src/a.ts first hands in an off-schema answer; fixing it takes one more round trip, so it settles **later**.
    // The repair step sits behind a real timer (delayMs), not just one extra microtask: the two asks’ request lines occasionally land
    // in two chunks of the child’s stdout and get admitted by the parent on two ticks (the measured admission gap jumps from 0.03ms to
    // 0.15ms); then a’s whole repair chain finishes before b’s request arrives, and "one more round trip" no longer means "settles later".
    // Only a real time difference makes the premise "completion order != array order" hold under any chunk split.
    const first = await runScript(FAN_OUT, {
      journal,
      worldReads: () => PATHS,
      asks: {
        "ask#1": ({ message }) =>
          message.instructions.includes("src/a.ts")
            ? [
                { type: "submit", payload: { approved: true } }, // Missing reason -> the engine flags a violation and demands a repair
                { type: "submit", payload: { approved: true, reason: "fixed" }, delayMs: 30 },
              ]
            : { type: "submit", payload: { approved: false, reason: "nit" } },
      },
    });
    expect(first.settlement).toEqual({ status: "completed", artifact: { reviewed: 2 } });

    const reportRows = journal
      .listNodes(RUN, { kinds: "all", withResult: true })
      .filter((n) => n.kind === "report")
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((n) => n.result);
    // Completion order != array order: the later-settling src/a.ts sits in second place.
    expect(reportRows).toEqual([
      { path: "src/b.ts", approved: false },
      { path: "src/a.ts", approved: true },
    ]);

    // Second pass: brand-new child process + the same journal, zero driver effects.
    const second = await runScript(FAN_OUT, {
      journal,
      worldReads: () => {
        throw new Error("resume 不应触发 world-read（应 journal 命中）");
      },
      onStartAsk: (instance) => {
        throw new Error(`resume 不应 startAsk：${instance.siteId}@${instance.ordinal}`);
      },
    });

    expect(second.settlement).toEqual(first.settlement);
    expect(journal.getRun(RUN)?.failure).toBeUndefined();
    expect(second.driver.startAskCount()).toBe(0);
    // Hits are released in the recorded settle order.
    expect(
      second.driver
        .eventsOfType("node-settled")
        .filter((e) => e.cached === true)
        .map((e) => `${e.instance.siteId}@${e.instance.ordinal}`),
    ).toEqual(["world-read#1@1", "ask#1@2", "ask#1@1"]);
    // report hits are silently skipped: not one is re-sent, and no row moves.
    expect(second.driver.eventsOfType("report")).toEqual([]);
    expect(
      journal
        .listNodes(RUN, { kinds: "all", withResult: true })
        .filter((n) => n.kind === "report")
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((n) => n.result),
    ).toEqual(reportRows);
  });
});
