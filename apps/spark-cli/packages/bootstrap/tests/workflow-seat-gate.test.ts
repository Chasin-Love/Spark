/**
 * The run-level seat gate (docs/dynamic-workflow/concurrency.md "Retuning a live run"):
 *   - after pressing down, working subagents park at the **next turn step** (tryAcquire miss -> runner emits
 *     queued -> driver reports waiting(slot)); acquire waits for a seat first, then passes the governor;
 *   - ask settlement or ceiling raise releases by FIFO; abort dequeues and rejects with signal.reason;
 *   - tool-side requests never park (distinguished by the subagent current in-flight tool count);
 *   - `activeAsks = working + parked`; no deadlock even at ceiling 1;
 *   - a run never pressed down is pure pass-through: tryAcquire hits every time, and governor-port call count matches having no gate.
 * Pure unit: no driver built, no engine run, only two facts fed to the gate.
 */

import { describe, expect, it } from "vitest";
import type {
  ModelRequestAdmission,
  ModelRequestAdmissionTicket,
  ModelRequestTarget,
} from "@spark/contracts";
import type { InstanceRef } from "@spark/dynamic-workflow";
import {
  createWorkflowRunSeatGate,
  type SeatGateSubagent,
  type WorkflowRunSeatGate,
} from "../src/app/workflow-seat-gate.js";

const MODEL = { providerId: "prov", modelId: "alpha" } as ModelRequestTarget;

/** The governor-port stand-in: only counts calls, always able to issue a ticket. */
function fakeGovernor(): {
  admission: ModelRequestAdmission;
  tryAcquireCalls: number;
  acquireCalls: number;
} {
  const ticket = { release: () => {} } as unknown as ModelRequestAdmissionTicket;
  const state = {
    tryAcquireCalls: 0,
    acquireCalls: 0,
    admission: {
      tryAcquire: () => {
        state.tryAcquireCalls++;
        return ticket;
      },
      acquire: async () => {
        state.acquireCalls++;
        return ticket;
      },
    } satisfies ModelRequestAdmission,
  };
  return state;
}

/** A subagent stand-in: its in-flight tool count is manually dialable (0 = its next request is a turn step). */
function fakeSubagent(toolsInFlight = 0): SeatGateSubagent & { tools: number } {
  const subagent = {
    tools: toolsInFlight,
    toolsInFlight: () => subagent.tools,
  };
  return subagent;
}

const instanceOf = (ordinal: number): InstanceRef => ({ siteId: "ask#1", ordinal });

/** Releasing is resolving a promise: let its then chain finish (acquire itself is also async, more than one hop). */
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

/** Registers n subagents as "working", wrapping each with an admission port. */
function seatWorkers(gate: WorkflowRunSeatGate, count: number) {
  return Array.from({ length: count }, (_unused, index) => {
    const key = `actor#1@${index + 1}`;
    const instance = instanceOf(index + 1);
    const governor = fakeGovernor();
    const subagent = fakeSubagent();
    gate.askStarted(key, instance);
    return {
      key,
      instance,
      governor,
      subagent,
      admission: gate.wrap(key, subagent, governor.admission)!,
    };
  });
}

describe("workflow seat gate", () => {
  it("从未被压低过的 run 是纯直通：tryAcquire 逐次命中，治理器照常收到每一次调用", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 4 });
    const workers = seatWorkers(gate, 4);
    for (const worker of workers) {
      expect(worker.admission.tryAcquire?.({ model: MODEL })).toBeDefined();
      await worker.admission.acquire({ model: MODEL });
    }
    expect(gate.stats()).toEqual({ limit: 4, working: 4, parked: 0 });
    for (const worker of workers) {
      expect(worker.governor.tryAcquireCalls).toBe(1);
      expect(worker.governor.acquireCalls).toBe(1);
    }
  });

  it("没有治理器端口时闸门也不凭空造一个（两条闸门要么一起在、要么一起不在）", () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    expect(gate.wrap("actor#1@1", fakeSubagent(), undefined)).toBeUndefined();
  });

  it("压低 4→1：三个在下一个 turn step 上停驻，一个始终在跑，activeAsks = working + parked", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 4 });
    const workers = seatWorkers(gate, 4);
    gate.setLimit(1);

    for (const worker of workers) {
      // A fast-path miss is exactly the condition for the runner to emit `model_request_queued` -> the driver reports waiting(slot).
      if (gate.stats().working > 1) {
        expect(worker.admission.tryAcquire?.({ model: MODEL })).toBeUndefined();
        void worker.admission.acquire({ model: MODEL });
      } else {
        expect(worker.admission.tryAcquire?.({ model: MODEL })).toBeDefined();
      }
    }

    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });
    // No parked one has touched the governor yet: seats first, governor after.
    expect(workers.slice(0, 3).every((worker) => worker.governor.acquireCalls === 0)).toBe(true);
  });

  it("上界 1、5 个在工作：恰好 4 个停驻，总有一个在跑（任何上界都不死锁）", () => {
    const gate = createWorkflowRunSeatGate({ limit: 5 });
    const workers = seatWorkers(gate, 5);
    gate.setLimit(1);
    const missed: string[] = [];
    for (const worker of workers) {
      if (worker.admission.tryAcquire?.({ model: MODEL }) === undefined) {
        missed.push(worker.key);
        void worker.admission.acquire({ model: MODEL });
      }
    }
    expect(missed).toEqual(workers.slice(0, 4).map((worker) => worker.key));
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 4 });
  });

  it("ask 结算按 FIFO 放行队首，并且只放一位", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const granted: string[] = [];
    for (const worker of workers.slice(0, 2)) {
      void worker.admission.acquire({ model: MODEL }).then(() => granted.push(worker.key));
    }
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });

    gate.askSettled(workers[2]!.instance);
    await flush();
    expect(granted).toEqual([workers[0]!.key]);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    gate.askSettled(workers[0]!.instance);
    await flush();
    expect(granted).toEqual([workers[0]!.key, workers[1]!.key]);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 0 });
  });

  it("抬高上界按 FIFO 放行到新上界为止；两次抬高各放一批", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 4 });
    const workers = seatWorkers(gate, 4);
    gate.setLimit(1);
    const granted: string[] = [];
    for (const worker of workers.slice(0, 3)) {
      void worker.admission.acquire({ model: MODEL }).then(() => granted.push(worker.key));
    }
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });

    gate.setLimit(2);
    await flush();
    expect(granted).toEqual([workers[0]!.key]);

    gate.setLimit(4);
    await flush();
    expect(granted).toEqual([workers[0]!.key, workers[1]!.key, workers[2]!.key]);
    expect(gate.stats()).toEqual({ limit: 4, working: 4, parked: 0 });
  });

  it("停驻期间 abort：出队、以 signal.reason 拒绝，并**回到 working**（不在 parked 即在工作）", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const controller = new AbortController();
    const reason = new Error("workflow ask cancelled");
    const aborted = workers[0]!.admission.acquire({ model: MODEL, signal: controller.signal });
    void workers[1]!.admission.acquire({ model: MODEL });
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });

    controller.abort(reason);
    await expect(aborted).rejects.toBe(reason);
    // Back to working: briefly exceeding the ceiling is a legal transient; the next one raising a turn request parks as usual.
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 1 });
  });

  // What aborts is **this request**, not necessarily this ask (driver transient re-drive and stream recovery both do this). The ask is still alive,
  // so every later turn step of it must still pass the seat - otherwise this one is never counted again, and the ceiling quietly drifts up.
  it("只是请求被 abort、ask 还活着：下一个 turn step 照旧受闸门约束并被计数", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const controller = new AbortController();
    const aborted = workers[0]!.admission.acquire({ model: MODEL, signal: controller.signal });
    void workers[1]!.admission.acquire({ model: MODEL });
    controller.abort(new Error("request aborted"));
    await expect(aborted).rejects.toThrow();
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 1 });

    // The same subagent next turn request: the fast path misses, then it parks, the count converging back to the ceiling.
    expect(workers[0]!.admission.tryAcquire?.({ model: MODEL })).toBeUndefined();
    void workers[0]!.admission.acquire({ model: MODEL });
    await flush();
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });
    expect(workers[0]!.governor.acquireCalls).toBe(0);
  });

  it("abort 之后 ask 才真的结算：腾掉它自己那一份，绝不放出一个它从未占过的座位", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const granted: string[] = [];
    const controller = new AbortController();
    const aborted = workers[0]!.admission.acquire({ model: MODEL, signal: controller.signal });
    void workers[1]!.admission.acquire({ model: MODEL }).then(() => granted.push(workers[1]!.key));
    controller.abort(new Error("workflow ask cancelled"));
    await expect(aborted).rejects.toThrow();
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 1 });

    gate.askSettled(workers[0]!.instance);
    await flush();
    // working 2 -> 1 = the ceiling: the unpark `working.size < limit` guard blocked that release.
    expect(granted).toEqual([]);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    // Only the truly running one settling turns to the queue head.
    gate.askSettled(workers[2]!.instance);
    await flush();
    expect(granted).toEqual([workers[1]!.key]);
  });

  it("已经 aborted 的 signal：当场拒绝，不进 FIFO，也从未离开 working", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    const workers = seatWorkers(gate, 2);
    gate.setLimit(1);
    const reason = new Error("already gone");
    await expect(
      workers[0]!.admission.acquire({ model: MODEL, signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 0 });
  });

  it("停驻者的 ask 反序结算（先 node-settled 后 abort）：出队、拒绝等待、不腾座位", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    const workers = seatWorkers(gate, 2);
    gate.setLimit(1);
    const waiting = workers[0]!.admission.acquire({ model: MODEL });
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    gate.askSettled(workers[0]!.instance);
    await expect(waiting).rejects.toThrow(/concurrency seat/);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 0 });
  });

  it("工具侧请求永不停驻：有工具在跑就直通治理器，工具跑完后的 turn step 才过座位", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const busy = workers[0]!;
    busy.subagent.tools = 2; // Two parallel WebSearch calls within one round

    expect(busy.admission.tryAcquire?.({ model: MODEL })).toBeDefined();
    await busy.admission.acquire({ model: MODEL });
    expect(busy.governor.acquireCalls).toBe(1);
    expect(gate.stats()).toEqual({ limit: 1, working: 3, parked: 0 });

    busy.subagent.tools = 0; // Both tools back; the next request is the next turn step of this ask
    expect(busy.admission.tryAcquire?.({ model: MODEL })).toBeUndefined();
    void busy.admission.acquire({ model: MODEL });
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 1 });
  });

  it("没有在飞 ask 的子代理（会话初始化、压缩）从不停驻", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    seatWorkers(gate, 2);
    gate.setLimit(1);
    const governor = fakeGovernor();
    const outsider = gate.wrap("actor#9@1", fakeSubagent(), governor.admission)!;

    expect(outsider.tryAcquire?.({ model: MODEL })).toBeDefined();
    await outsider.acquire({ model: MODEL });
    expect(governor.acquireCalls).toBe(1);
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 0 });
  });

  it("闸门没见过开始的实例结算是**严格**无操作：不腾座位、不放行", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    const workers = seatWorkers(gate, 2);
    gate.setLimit(1);
    const granted: string[] = [];
    void workers[0]!.admission.acquire({ model: MODEL }).then(() => granted.push(workers[0]!.key));
    await flush();
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    // The three `node-settled` kinds that never go through startAsk: the cache-hit ask (`cached: true`, no queued/dispatched),
    // world-read / world.run nodes (another site family), and the one never dispatched because session creation failed.
    gate.askSettled({ siteId: "ask#1", ordinal: 99 });
    gate.askSettled({ siteId: "world#3", ordinal: 1 });
    gate.askSettled({ siteId: "run#2", ordinal: 1 });
    await flush();
    expect(granted).toEqual([]);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });
  });

  // The scheduler does activeAsks++ at pumpActor, while the gate counts someone into working only at driver.startAsk - sandwiched
  // between is `ensureSession` (building the actor session, persisting, building the task link). When the press-down lands exactly in this window,
  // that subagent later startAsk pushes working past the ceiling again, so its first turn step must park.
  it("压低落在 ensureSession 窗口里：后到的子代理照样停驻，没有人被停驻两次，计数收敛到上界", async () => {
    const gate = createWorkflowRunSeatGate({ limit: 3 });
    const workers = seatWorkers(gate, 3);
    gate.setLimit(1);
    const granted: string[] = [];
    for (const worker of workers.slice(0, 2)) {
      void worker.admission.acquire({ model: MODEL }).then(() => granted.push(worker.key));
    }
    await flush();
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });

    // The fourth subagent only now emerges from ensureSession (its activeAsks was recorded before the press-down).
    const late = "actor#1@4";
    const lateGovernor = fakeGovernor();
    const lateSubagent = fakeSubagent();
    const lateAdmission = gate.wrap(late, lateSubagent, lateGovernor.admission)!;
    gate.askStarted(late, instanceOf(4));
    expect(gate.stats()).toEqual({ limit: 1, working: 2, parked: 2 });

    expect(lateAdmission.tryAcquire?.({ model: MODEL })).toBeUndefined();
    void lateAdmission.acquire({ model: MODEL }).then(() => granted.push(late));
    await flush();
    // Three queued, one running: working converges back to the ceiling, nobody counted twice.
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });
    expect(lateGovernor.acquireCalls).toBe(0);

    // The running one settles: the queue head released, the queue minus one, working still at the ceiling.
    gate.askSettled(workers[2]!.instance);
    await flush();
    expect(granted).toEqual([workers[0]!.key]);
    expect(gate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });
  });

  it("同一个 actor 接连两个 ask：加入是幂等的，不会把一个人数成两个", () => {
    const gate = createWorkflowRunSeatGate({ limit: 2 });
    gate.askStarted("actor#1@1", instanceOf(1));
    gate.askSettled(instanceOf(1));
    gate.askStarted("actor#1@1", instanceOf(2));
    gate.askStarted("actor#1@1", instanceOf(3));
    expect(gate.stats()).toEqual({ limit: 2, working: 1, parked: 0 });
  });
});
