/**
 * Unit tests of the session quiescence ledger (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
 * "Amend-resume", the "What is imported" row).
 *
 * What is tested is a bounded wait: the superseded predecessor was just aborted and its turn may still land its last few messages; amend only discusses
 * continuing in-flight asks of **fully written** sessions. The clock is injected, so not a millisecond is truly slept here.
 */

import { describe, expect, it } from "vitest";
import {
  AMEND_TRANSCRIPT_QUIESCE_MS,
  createActorSessionQuiescence,
  releaseActorSessions,
} from "../src/app/workflow-driver-quiescence.js";

/** Manual clock: records the alarms scheduled; the test itself decides whether they ring. */
function manualSchedule(): {
  clock: { schedule: (callback: () => void, delayMs: number) => () => void };
  /** Delays of all alarms still unwithdrawn and unfired. */
  pending: () => number[];
  /** Fires all queued alarms (simulating "time is up"). */
  fire: () => void;
} {
  const alarms = new Map<number, { callback: () => void; delayMs: number }>();
  let next = 0;
  return {
    clock: {
      schedule(callback, delayMs) {
        const id = next++;
        alarms.set(id, { callback, delayMs });
        return () => alarms.delete(id);
      },
    },
    pending: () => [...alarms.values()].map((alarm) => alarm.delayMs),
    fire: () => {
      // Snapshot before firing: callbacks mutate alarms (withdrawing alarms), and mutating while iterating is undefined behavior.
      const firing = [...alarms.values()];
      alarms.clear();
      for (const alarm of firing) alarm.callback();
    },
  };
}

/** A turn-finalization chain whose landing moment the test decides. */
function deferredTurn(): { promise: Promise<void>; settle: () => void } {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("createActorSessionQuiescence", () => {
  it("没有在飞 turn 的会话立刻静默（一个闹钟都不排）", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    ledger.noteDisposed("sess-a", undefined);
    ledger.noteDisposed("sess-b", undefined);

    expect(await ledger.quietSessions()).toEqual(new Set(["sess-a", "sess-b"]));
    expect(timer.pending()).toEqual([]);
  });

  it("上界内落地的 turn 算静默，并撤掉闹钟", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    const turn = deferredTurn();
    ledger.noteDisposed("sess-a", turn.promise);

    const asked = ledger.quietSessions();
    expect(timer.pending()).toEqual([AMEND_TRANSCRIPT_QUIESCE_MS]);
    turn.settle();
    expect(await asked).toEqual(new Set(["sess-a"]));
    // The alarm must be withdrawn: an unrung setTimeout would drag the CLI exit to its ceiling.
    expect(timer.pending()).toEqual([]);
  });

  // A turn-finalization chain rejecting also counts as quiescent: success or failure is irrelevant to "still writing this session".
  it("落地方式是 reject 也算静默", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    ledger.noteDisposed("sess-a", Promise.reject(new Error("turn blew up")));

    expect(await ledger.quietSessions()).toEqual(new Set(["sess-a"]));
  });

  // A session not landed by the deadline is **not** treated as quiescent and reused - it merely cannot get inFlight (the pre-feature behavior).
  it("到点仍未落地 → 不静默，其余会话照常静默", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    const slow = deferredTurn();
    const quick = deferredTurn();
    ledger.noteDisposed("sess-slow", slow.promise);
    ledger.noteDisposed("sess-quick", quick.promise);
    ledger.noteDisposed("sess-idle", undefined);

    const asked = ledger.quietSessions();
    quick.settle();
    timer.fire();

    expect(await asked).toEqual(new Set(["sess-quick", "sess-idle"]));
  });

  // What is handed over is a snapshot: a session landing after the deadline must not grow the set behind the caller back.
  it("交出的集合不随后续落地而变大", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    const slow = deferredTurn();
    ledger.noteDisposed("sess-slow", slow.promise);

    const asked = ledger.quietSessions();
    timer.fire();
    const quiet = await asked;
    expect(quiet).toEqual(new Set());

    slow.settle();
    await Promise.resolve();
    expect(quiet).toEqual(new Set());
  });

  it("可重复询问（amend 之外没有别的读者，但账本不因一次询问而作废）", async () => {
    const timer = manualSchedule();
    const ledger = createActorSessionQuiescence({ clock: timer.clock });
    ledger.noteDisposed("sess-a", undefined);

    expect(await ledger.quietSessions()).toEqual(new Set(["sess-a"]));
    expect(await ledger.quietSessions()).toEqual(new Set(["sess-a"]));
  });
});

it("owner drain waits beyond actor turn for resource cleanup and propagates failure", async () => {
  const ledger = createActorSessionQuiescence();
  const turn = deferredTurn();
  const cleanup = deferredTurn();
  let entered = false;
  const release = releaseActorSessions(
    {} as never,
    [
      {
        sessionId: "closing-actor",
        turn: turn.promise,
        modelActivity: { unsubscribe() {} },
        runtime: {
          beginShutdown() {},
          closeOwnedWork: async () => {},
          close: async () => {
            await turn.promise;
            entered = true;
            await cleanup.promise;
            throw new Error("actor cleanup failed");
          },
        },
      },
    ] as never,
    ledger,
  );
  let drained = false;
  const drain = ledger.drain().then(() => {
    drained = true;
  });
  const failed = expect(drain).rejects.toThrow("actor cleanup failed");
  turn.settle();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(entered).toBe(true);
  expect(drained).toBe(false);
  cleanup.settle();
  await failed;
  await expect(release).rejects.toThrow("actor cleanup failed");
});

it("retries the owned actor resource without replaying its completed turn", async () => {
  const ledger = createActorSessionQuiescence();
  let attempts = 0;
  const close = async () => {
    if (++attempts === 1) throw new Error("temporary browser failure");
  };
  const released = releaseActorSessions(
    {} as never,
    [
      {
        sessionId: "retry",
        modelActivity: { unsubscribe() {} },
        runtime: { beginShutdown() {}, close },
      },
    ] as never,
    ledger,
  );
  await expect(released).rejects.toThrow("temporary browser failure");
  await expect(ledger.drain()).resolves.toBeUndefined();
  await ledger.drain();
  expect(attempts).toBe(2);
});
