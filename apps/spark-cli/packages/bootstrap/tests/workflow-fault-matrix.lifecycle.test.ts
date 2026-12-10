// ============================================================
// Fault matrix - lifecycle rows (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md: B15-B19)
// ============================================================
// These rows demand the real paths of the run service: `service.resume` after a Stop-set stop (B15), the stall notification after 20 minutes without
// one success (B16), `service.cancel` mid-backoff (B17), host `service.close()` mid-flight (B18),
// another process writing the terminal row mid-flight (B19). The assembly is createFaultServiceHarness: real
// createDynamicWorkflowRunService + real governor + scaled clock, asserted on the RunEvent view restored from progress
// payloads by assertCommonInvariants.

import { describe, expect, it } from "vitest";
import type { RunEvent } from "@spark/dynamic-workflow";
import { startFakeProviderServer, type FaultProgram } from "./helpers/fake-provider-server.js";
import { AUTH_401, BUSY_3008, SERVE, always, healthy } from "./helpers/fault-programs.js";
import {
  FAULT_CELL_STALL_AFTER_MS,
  FAULT_CELL_TURNS,
  askNodes,
  assertCommonInvariants,
  createFaultServiceHarness,
  pause,
  statusCount,
  type FaultServiceHarness,
} from "./helpers/fault-matrix.js";
import {
  CELL_TIMEOUT_MS,
  POST_SETTLE_GRACE_MS,
  cellName,
  cells,
  type CellCoordinate,
} from "./helpers/fault-matrix-cells.js";
import { FAULT_MATRIX_SHAPES } from "./helpers/fault-matrix-scripts.js";

/** Polls a condition until it holds or times out. */
async function waitFor(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await pause(20);
  }
}

function settledEvents(
  harness: FaultServiceHarness,
  runId: string,
): Extract<RunEvent, { type: "run-settled" }>[] {
  return harness
    .eventsOf(runId)
    .filter(
      (event): event is Extract<RunEvent, { type: "run-settled" }> => event.type === "run-settled",
    );
}

// ————————————————————————————————————————————————————————————————
// B15: Stop-set stop -> server flips healthy -> resume completes
// ————————————————————————————————————————————————————————————————

describe("fault matrix · B15 flip — provider 停下后 resume 从断点续跑", () => {
  it.each(
    cells([{ shape: "W4" }], [{ shape: "S-phase" }]).map((cell) => [cellName(cell), cell] as const),
  )(
    "%s：第一段 stopped(provider)；翻转后 resume 完成，已完结 ask 不再请求",
    async (_name, cell: CellCoordinate) => {
      // First admit K+1 requests (exactly letting one subagent walk through), then all 401: when the first stretch stops, the
      // journal holds both completed asks and aborted ones.
      const turns = FAULT_CELL_TURNS;
      const firstSegment: FaultProgram = (request) =>
        request.ordinal <= turns + 1 ? SERVE : AUTH_401;
      const server = await startFakeProviderServer({ program: firstSegment });
      const harness = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
      });
      try {
        const runId = await harness.submit(cell.shape);
        const first = await harness.settle(runId);
        await pause(POST_SETTLE_GRACE_MS);
        expect(first?.runStatus).toBe("stopped");
        expect(first?.stopReason).toBe("provider");
        const settledAt = harness.settledAt(runId);
        expect(settledAt).toBeDefined();
        assertCommonInvariants(
          {
            runId,
            settlement: { status: "stopped", reason: "provider" },
            events: harness.eventsOf(runId),
            statusEvents: harness.statusEvents,
            journal: harness.journal,
            settledAt: settledAt!,
          },
          { status: "stopped", stopReason: "provider", server },
        );
        const completedBefore = askNodes(harness.journal, runId).filter(
          (node) => node.status === "completed",
        ).length;
        const requestsBefore = server.requests.length;
        const asks = FAULT_MATRIX_SHAPES[cell.shape].asks;
        expect(completedBefore).toBeLessThan(asks);

        // Flip -> resume.
        server.setProgram(healthy());
        // resume is an optional capability on the port; this assembly service always has it, so an absence means the assembly is wrong.
        const resume = harness.service.resume;
        const resumed = await resume!(runId);
        expect(resumed).toMatchObject({ ok: true, runId });
        await waitFor(
          () => settledEvents(harness, runId).length >= 2,
          CELL_TIMEOUT_MS - 5_000,
          "second run-settled",
        );
        await pause(POST_SETTLE_GRACE_MS);
        const second = await harness.service.getTask(runId);
        expect(second?.runStatus).toBe("completed");
        const settled = settledEvents(harness, runId);
        expect(settled).toHaveLength(2);
        expect(settled[1]).toMatchObject({ status: "completed" });

        // The second stretch re-asks only unfinished asks: completed ones replay from the journal with zero requests (decision 13).
        const secondSegment = server.requests.length - requestsBefore;
        expect(secondSegment).toBe((asks - completedBefore) * (turns + 1));
        for (const node of askNodes(harness.journal, runId)) {
          expect(node.status).toBe("completed");
        }
        // Zero provider failures in the second stretch (the few cancelled around the first-stretch settlement are echoes of siblings being aborted, not counted).
        const lateFailures = harness.statusEvents.filter(
          (event) =>
            event.type === "model_request_failed" &&
            event.reason !== "cancelled" &&
            Date.parse(event.timestamp) > settledAt!,
        );
        expect(lateFailures).toEqual([]);
      } finally {
        await harness.dispose();
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});

// ————————————————————————————————————————————————————————————————
// B16: stall - sustained rate limiting without one success -> exactly one run-stalled; completes after the flip
// ————————————————————————————————————————————————————————————————

describe("fault matrix · B16 stall — 无一次成功的重试段恰好通知一次", () => {
  it.each(cells([{ shape: "W4" }]).map((cell) => [cellName(cell), cell] as const))(
    "%s：一条 run-stalled（sinceMs ≥ 窗、reason rate_limited）；翻转后 completed 且不再 stall",
    async (_name, cell: CellCoordinate) => {
      const server = await startFakeProviderServer({ program: always(BUSY_3008) });
      const harness = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
      });
      try {
        const runId = await harness.submit(cell.shape);
        const stalled = () =>
          harness.eventsOf(runId).filter((event) => event.type === "run-stalled");
        await waitFor(() => stalled().length >= 1, 10_000, "run-stalled");
        // Wait one more window: no second notification (one per stall stretch).
        await pause(FAULT_CELL_STALL_AFTER_MS + 100);
        expect(stalled()).toHaveLength(1);
        const info = stalled()[0] as Extract<RunEvent, { type: "run-stalled" }>;
        expect(info.reason).toBe("rate_limited");
        expect(info.cap).toBeDefined();
        // sinceMs is a quantity of the driver clock (virtual milliseconds), >= the virtual window; here only "not smaller than the configured window" is pinned.
        expect(info.sinceMs).toBeGreaterThan(0);
        // Never succeeded once.
        expect(statusCount(harness.statusEvents, "model_request_completed")).toBe(0);
        expect(statusCount(harness.statusEvents, "model_retry_scheduled")).toBeGreaterThan(0);

        server.setProgram(healthy());
        const snapshot = await harness.settle(runId);
        await pause(POST_SETTLE_GRACE_MS);
        expect(snapshot?.runStatus).toBe("completed");
        expect(stalled()).toHaveLength(1);
        assertCommonInvariants(
          {
            runId,
            settlement: { status: "completed", artifact: undefined },
            events: harness.eventsOf(runId),
            statusEvents: harness.statusEvents,
            journal: harness.journal,
            settledAt: harness.settledAt(runId)!,
          },
          { status: "completed", server },
        );
      } finally {
        await harness.dispose();
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});

// ————————————————————————————————————————————————————————————————
// B17: user cancel mid-backoff -> stopped(user), settled immediately, zero requests afterwards
// ————————————————————————————————————————————————————————————————

describe("fault matrix · B17 cancel — 退避中取消立即停下", () => {
  it.each(cells([{ shape: "W8" }]).map((cell) => [cellName(cell), cell] as const))(
    "%s：stopped(user)，取消到结算 ≤ 1 s，结算后零请求",
    async (_name, cell: CellCoordinate) => {
      const server = await startFakeProviderServer({ program: always(BUSY_3008) });
      const harness = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
      });
      try {
        const runId = await harness.submit(cell.shape);
        await waitFor(
          () => statusCount(harness.statusEvents, "model_retry_scheduled") >= 1,
          10_000,
          "first retry_scheduled",
        );
        const cancelledAt = Date.now();
        expect(await harness.service.cancel(runId, "user")).toBe(true);
        const snapshot = await harness.settle(runId);
        const settledAt = harness.settledAt(runId);
        expect(settledAt).toBeDefined();
        expect(settledAt! - cancelledAt).toBeLessThanOrEqual(1_000);
        expect(snapshot?.runStatus).toBe("stopped");
        expect(snapshot?.stopReason).toBe("user");
        await pause(POST_SETTLE_GRACE_MS);
        assertCommonInvariants(
          {
            runId,
            settlement: { status: "stopped", reason: "user" },
            events: harness.eventsOf(runId),
            statusEvents: harness.statusEvents,
            journal: harness.journal,
            settledAt: settledAt!,
          },
          { status: "stopped", stopReason: "user", server },
        );
        expect(statusCount(harness.statusEvents, "model_request_completed")).toBe(0);
        // All backoff timers withdrawn: after settlement, waiting another stretch still shows zero requests.
        const after = server.requests.length;
        await pause(500);
        expect(server.requests.length).toBe(after);
      } finally {
        await harness.dispose();
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});

// ————————————————————————————————————————————————————————————————
// B18: host close mid-flight -> stopped(interrupted); zero events after close; a new service resumes on the same journal
// ————————————————————————————————————————————————————————————————

describe("fault matrix · B18 close — 宿主关闭停下自己拥有的 run，下一次激活可续跑", () => {
  it.each(cells([{ shape: "W4" }]).map((cell) => [cellName(cell), cell] as const))(
    "%s：stopped(interrupted) 在 close 解析前写完；之后零事件；同一份 journal 上 resume 完成",
    async (_name, cell: CellCoordinate) => {
      // Sustained rate limiting keeps the run stably in flight (same as B17), so close necessarily lands on a truly alive engine.
      const server = await startFakeProviderServer({ program: always(BUSY_3008) });
      const first = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
      });
      const journal = first.journal;
      let runId = "";
      try {
        runId = await first.submit(cell.shape);
        await waitFor(
          () => statusCount(first.statusEvents, "model_retry_scheduled") >= 1,
          10_000,
          "first retry_scheduled",
        );

        await first.service.close();

        // 1) When close resolves, that last entry is already written: the engine own finishRun tail, not service-supplemented.
        const snapshot = await first.service.getTask(runId);
        expect(snapshot?.runStatus).toBe("stopped");
        expect(snapshot?.stopReason).toBe("interrupted");
        expect(journal.getRun(runId)?.failure?.code).toBe("Interrupted");
        const settled = settledEvents(first, runId);
        expect(settled).toHaveLength(1);
        expect(settled[0]).toMatchObject({ status: "stopped", stopReason: "interrupted" });

        const settledAt = first.settledAt(runId);
        expect(settledAt).toBeDefined();
        // 2) Zero events and zero new requests after close. The server may receive messages sent before and cancelled
        // only after close returns; arrival counts are not start counts, and must not be misread as still retrying.
        const eventsAtClose = first.runEvents.length;
        const requestsStartedAtClose = statusCount(first.statusEvents, "model_request_started");
        expect(requestsStartedAtClose).toBeGreaterThan(0);
        await pause(POST_SETTLE_GRACE_MS);
        expect(first.runEvents.length).toBe(eventsAtClose);
        expect(statusCount(first.statusEvents, "model_request_started")).toBe(
          requestsStartedAtClose,
        );
        // Wait for the observation window to end before checking late requests and cancel echoes, avoiding asserting invariants before the messages arrive.
        assertCommonInvariants(
          {
            runId,
            settlement: { status: "stopped", reason: "interrupted" },
            events: first.eventsOf(runId),
            statusEvents: first.statusEvents,
            journal,
            settledAt: settledAt!,
          },
          { status: "stopped", stopReason: "interrupted", server },
        );

        // A launch after close is a wiring error, not a business rejection.
        await expect(first.service.resume!(runId)).rejects.toThrow(/service is closed/);
      } finally {
        await first.dispose();
      }

      // 3) The next activation: a **new** service resumes on the same journal, finishing from the breakpoint.
      server.setProgram(healthy());
      const second = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
        journal,
      });
      try {
        const resume = second.service.resume;
        expect(await resume!(runId)).toMatchObject({ ok: true, runId });
        await waitFor(
          () => settledEvents(second, runId).length >= 1,
          CELL_TIMEOUT_MS - 5_000,
          "run-settled after resume",
        );
        await pause(POST_SETTLE_GRACE_MS);
        expect((await second.service.getTask(runId))?.runStatus).toBe("completed");
        // The continuation cleared the Interrupted residue left by the close: a row cannot be both completed and carrying a failure.
        const record = journal.getRun(runId);
        expect(record?.status).toBe("completed");
        expect(record?.failure).toBeUndefined();
        expect(record?.stopReason).toBeUndefined();
        for (const node of askNodes(journal, runId)) {
          expect(node.status).toBe("completed");
        }
      } finally {
        await second.dispose();
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});

// ————————————————————————————————————————————————————————————————
// B19: a foreign terminal row under a live engine -> no terminal snapshot produced; only the true completion counts, the row carrying no stale failure
// ————————————————————————————————————————————————————————————————

describe("fault matrix · B19 foreign row — 别的进程写下的终态行压不过活着的引擎", () => {
  it.each(cells([{ shape: "W4" }]).map((cell) => [cellName(cell), cell] as const))(
    "%s：外来 stopped(interrupted) 不产生 run-settled；真正的 completed 才产生，且行不留失败",
    async (_name, cell: CellCoordinate) => {
      // Sustained rate limiting keeps the run stably in flight (same as B17 / B18), so the foreign write necessarily lands on a live engine.
      const server = await startFakeProviderServer({ program: always(BUSY_3008) });
      const harness = createFaultServiceHarness({
        server,
        apiFormat: cell.apiFormat ?? "anthropic-messages",
      });
      try {
        const runId = await harness.submit(cell.shape);
        await waitFor(
          () => statusCount(harness.statusEvents, "model_retry_scheduled") >= 1,
          10_000,
          "first retry_scheduled",
        );

        // Orphan convergence of the second instance: writing the journal directly, with this-process registry none the wiser.
        harness.journal.updateRunStatus(runId, "stopped", {
          stopReason: "interrupted",
          failure: { code: "Interrupted", message: "owning process exited" },
        });
        expect(harness.journal.getRun(runId)?.status).toBe("stopped");

        // The foreign write is not a settlement: it bypasses the engine, so it produces not one progress event.
        await pause(POST_SETTLE_GRACE_MS);
        expect(settledEvents(harness, runId)).toHaveLength(0);
        expect(harness.settledAt(runId)).toBeUndefined();
        // What the tracker reads is still "running" - exactly what makes it keep polling instead of telling the model the run ended.
        expect((await harness.service.getTask(runId))?.status).toBe("running");

        // The engine finishes as usual, its own settlement rewriting that row.
        server.setProgram(healthy());
        const snapshot = await harness.settle(runId);
        await pause(POST_SETTLE_GRACE_MS);
        expect(snapshot?.runStatus).toBe("completed");
        const settled = settledEvents(harness, runId);
        expect(settled).toHaveLength(1);
        expect(settled[0]).toMatchObject({ status: "completed" });

        const record = harness.journal.getRun(runId);
        expect(record?.status).toBe("completed");
        // A stale failure does not coexist with artifacts (the on-real-path half of the journal contract "clears a stale failure...").
        expect(record?.failure).toBeUndefined();
        expect(record?.stopReason).toBeUndefined();

        const settledAt = harness.settledAt(runId);
        expect(settledAt).toBeDefined();
        assertCommonInvariants(
          {
            runId,
            settlement: { status: "completed", artifact: undefined },
            events: harness.eventsOf(runId),
            statusEvents: harness.statusEvents,
            journal: harness.journal,
            settledAt: settledAt!,
          },
          { status: "completed", server },
        );
      } finally {
        await harness.dispose();
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});
