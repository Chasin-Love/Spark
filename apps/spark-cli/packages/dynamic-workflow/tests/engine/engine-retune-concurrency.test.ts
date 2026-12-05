/**
 * Changing this run own concurrency upper bound in place (`engine.setMaxConcurrency`, docs/dynamic-workflow/concurrency.md
 * "Two bounds on a run"). What is tested here is the **first bound**: the scheduler in-flight-ask cap, measured in subagents.
 * The process-level shared cap (measured in model requests) lives below the driver, unrelated to this file.
 *
 * The same fixture posture as engine-concurrency-observations.test.ts, in its own file: that one tests the three observations the engine only records,
 * this one tests the engine sole concurrency **command**.
 */

import { describe, expect, it } from "vitest";
import {
  InMemoryJournalStore,
  WorkflowEngine,
  type AskSpec,
  type Caps,
  type InstanceRef,
  type RunEvent,
} from "../../src/engine/index.js";
import { FakeDriver, flush } from "./fake-driver.js";

const RUN = "run";
const inst = (siteId: string, ordinal = 1): InstanceRef => ({ siteId, ordinal });
const untypedSpecs = (...siteIds: string[]): Map<string, AskSpec> =>
  new Map(siteIds.map((id) => [id, { typed: false } as AskSpec]));

const SITES = ["ask#1", "ask#2", "ask#3"] as const;

function setup(caps: Caps, journal = new InMemoryJournalStore()) {
  const driver = new FakeDriver(journal);
  const engine = new WorkflowEngine({
    runId: RUN,
    driver,
    caps,
    askSpecs: untypedSpecs(...SITES),
    validate: () => [],
  });
  return { journal, driver, engine };
}

/**
 * One ask per actor: the scheduler serializes one actor, so "whether one more may dispatch" is decided by the concurrency cap alone.
 * Returns each ask promise (in site order).
 */
function askEachOnItsOwnActor(engine: WorkflowEngine, count: number): Array<Promise<unknown>> {
  return SITES.slice(0, count).map((siteId, i) => {
    const actor = engine.createActor(`actor#${i + 1}`);
    return engine.ask(siteId, actor, `A${i + 1}`);
  });
}

const capsEvents = (driver: FakeDriver): Array<Extract<RunEvent, { type: "run-caps-changed" }>> =>
  driver.eventsOfType("run-caps-changed");

describe("WorkflowEngine — setMaxConcurrency（就地改本 run 的并发上界）", () => {
  it("调低：不再派发新 ask，在飞的照常跑完", async () => {
    const { engine, driver } = setup({ maxConcurrency: 2 });
    const [p1, p2, p3] = askEachOnItsOwnActor(engine, 3);
    await flush();
    expect(driver.startAskCount()).toBe(2);

    expect(engine.setMaxConcurrency(1)).toBe(true);
    await flush();
    // Lowering recalls no already-dispatched ask, and dispatches no extra one out of thin air.
    expect(driver.startAskCount()).toBe(2);
    expect(driver.cancels).toEqual([]);

    // One in-flight ask settling still leaves 1 in flight => the third ask in the queue must not be let through.
    engine.askTurnEnded(inst("ask#1"), "R1");
    await expect(p1).resolves.toBe("R1");
    await flush();
    expect(driver.startAskCount()).toBe(2);

    // Only at 0 in flight does its turn come.
    engine.askTurnEnded(inst("ask#2"), "R2");
    await expect(p2).resolves.toBe("R2");
    await flush();
    expect(driver.startAskCount()).toBe(3);
    engine.askTurnEnded(inst("ask#3"), "R3");
    await expect(p3).resolves.toBe("R3");
  });

  it("抬高：排队中的 ask 立刻派发，不必等下一次结算", async () => {
    const { engine, driver } = setup({ maxConcurrency: 1 });
    const asks = askEachOnItsOwnActor(engine, 3);
    await flush();
    expect(driver.startAskCount()).toBe(1);

    expect(engine.setMaxConcurrency(3)).toBe(true);
    await flush();
    expect(driver.startAskCount()).toBe(3);

    for (const [i, site] of SITES.entries()) engine.askTurnEnded(inst(site), `R${i + 1}`);
    await expect(Promise.all(asks)).resolves.toEqual(["R1", "R2", "R3"]);
  });

  it("记一条事件，带改前改后的两份 caps，并把新值写进 journal 行", () => {
    const { engine, driver, journal } = setup({ maxConcurrency: 8 });
    expect(engine.setMaxConcurrency(2)).toBe(true);

    expect(capsEvents(driver)).toEqual([
      {
        type: "run-caps-changed",
        runId: RUN,
        caps: { maxConcurrency: 2 },
        previous: { maxConcurrency: 8 },
      },
    ]);
    expect(journal.getRun(RUN)?.caps).toEqual({ maxConcurrency: 2 });
    // Only this column is touched: status and usage are outside this write.
    expect(journal.getRun(RUN)?.status).toBe("running");

    // The event landed in the journal too (both rails got the same event).
    const stored = journal
      .listEvents(RUN, { types: "all", reportItems: "all" })
      .filter((e) => e.event.type === "run-caps-changed");
    expect(stored).toHaveLength(1);
  });

  it("同值：返回 false，不写库也不发事件", () => {
    const { engine, driver, journal } = setup({ maxConcurrency: 4 });
    const eventsBefore = driver.events.length;
    expect(engine.setMaxConcurrency(4)).toBe(false);
    expect(driver.events.length).toBe(eventsBefore);
    expect(capsEvents(driver)).toEqual([]);
    expect(journal.getRun(RUN)?.caps).toEqual({ maxConcurrency: 4 });
  });

  it("run 已结算：返回 false，不写库也不发事件（竞态下调用方回落到一次真正的 amend）", () => {
    const { engine, driver, journal } = setup({ maxConcurrency: 4 });
    engine.complete("done");
    const eventsBefore = driver.events.length;

    expect(engine.setMaxConcurrency(1)).toBe(false);
    expect(driver.events.length).toBe(eventsBefore);
    expect(capsEvents(driver)).toEqual([]);
    expect(journal.getRun(RUN)?.caps).toEqual({ maxConcurrency: 4 });
  });

  it("非有限值：按落库归一拒掉，不毒化 caps_max_concurrency", () => {
    const { engine, driver, journal } = setup({ maxConcurrency: 4 });
    expect(engine.setMaxConcurrency(Number.NaN)).toBe(false);
    // Clamping to [1, ...] landing on the current value is a no-op the same way (the true ceiling clamp is caller-side).
    expect(engine.setMaxConcurrency(0)).toBe(true);
    expect(journal.getRun(RUN)?.caps).toEqual({ maxConcurrency: 1 });
    expect(capsEvents(driver)).toHaveLength(1);
  });

  it("resume 读到的是改后的值，且 replay 仍然确定（命中的 ask 零派发）", async () => {
    const journal = new InMemoryJournalStore();
    const first = setup({ maxConcurrency: 8 }, journal);
    const actor = first.engine.createActor("actor#1");
    const p = first.engine.ask("ask#1", actor, "A1");
    await flush();
    expect(first.engine.setMaxConcurrency(2)).toBe(true);
    first.engine.askTurnEnded(inst("ask#1"), "R1");
    await expect(p).resolves.toBe("R1");
    first.engine.stop("user");

    // resume caps come from the journal row (the same read host-side: dynamic-workflow-run-submit record.caps).
    const resumedCaps = journal.getRun(RUN)!.caps;
    expect(resumedCaps).toEqual({ maxConcurrency: 2 });

    const second = setup(resumedCaps, journal);
    const actor2 = second.engine.createActor("actor#1");
    await expect(second.engine.ask("ask#1", actor2, "A1")).resolves.toBe("R1");
    await flush();
    // A hit short-circuits: the extra run-caps-changed in the journal plays no part in the replay judgment.
    expect(second.driver.startAskCount()).toBe(0);
    expect(second.driver.cachedSettleOrder()).toEqual(["ask#1@1"]);
    expect(second.driver.eventsOfType("run-started")[0]?.caps).toEqual({ maxConcurrency: 2 });
    expect(capsEvents(second.driver)).toEqual([]);
  });
});
