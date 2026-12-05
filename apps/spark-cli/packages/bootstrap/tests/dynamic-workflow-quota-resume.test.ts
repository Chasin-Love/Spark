/**
 * A quota-stopped run resumes automatically at its time (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
 * 「Resuming after a quota reset」）。
 *
 * The sole data source is the journal run row; the timer is only a wake-up, and the row is re-read at the time before deciding. Here a fake clock and a fake journal
 * pin: cold-start scanning, post-settlement scheduling in this process, re-checking at the time, no resume when the row changed, no resume when the reset moment does not advance, dispose,
 * plus the two added in MR !3072 review: a journal read failure never escapes the callback (CR-01), and transient refusals get bounded make-up (SG-01).
 */

import { describe, expect, it, vi } from "vitest";
import type { DynamicWorkflowRunResumeResult } from "@spark/contracts";
import type { RunRecord } from "@spark/dynamic-workflow";
import {
  WORKFLOW_QUOTA_RESUME_MARGIN_MS,
  WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS,
  WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS,
  WORKFLOW_QUOTA_RESUME_RETRY_LIMIT,
  startWorkflowQuotaAutoResume,
} from "../src/app/dynamic-workflow-quota-resume.js";

const SESSION = "sess-quota";
const HOUR = 60 * 60 * 1000;

/** Advance steps allowances step by step from resetAt: the make-up timers are scheduled mid-firing, relative to the then-current clock. */
async function stepThrough(
  h: { advanceTo(at: number): Promise<void> },
  resetAt: number,
  steps: number,
): Promise<void> {
  for (let step = 1; step <= steps; step += 1) {
    await h.advanceTo(resetAt + step * WORKFLOW_QUOTA_RESUME_MARGIN_MS);
  }
}

/** Let the resume promise chain (the Promise.resolve wrapping and the then callbacks) run out. */
async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

function quotaStopped(runId: string, resetAt: number | undefined): RunRecord {
  return {
    runId,
    status: "stopped",
    stopReason: "provider",
    parentSessionId: SESSION,
    failure: {
      code: "ProviderStop",
      message: "quota",
      providerStop: {
        kind: "quota",
        reason: "rate_limited",
        providerCode: "1308",
        ...(resetAt === undefined ? {} : { resetAt }),
      },
    },
  } as unknown as RunRecord;
}

interface HarnessOptions {
  /** Default: change the row to running and answer ok (the same effect as a real resume). */
  resume?: (runId: string) => Promise<DynamicWorkflowRunResumeResult>;
}

function harness(initial: RunRecord[] = [], options: HarnessOptions = {}) {
  let now = Date.parse("2026-10-19T08:00:00.000Z");
  const rows = new Map(initial.map((row) => [row.runId, row]));
  /** Once set, getRun throws it: simulating journal closed, a SQLite handle exception. */
  let readError: Error | undefined;
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  const timers: { at: number; callback: () => void; cancelled: boolean }[] = [];
  const listeners: ((notice: { runId: string; liveRunCount: number }) => void)[] = [];
  const resumed: string[] = [];
  const clock = {
    now: () => now,
    schedule: (callback: () => void, delayMs: number) => {
      const timer = { at: now + delayMs, callback, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  };
  const service = startWorkflowQuotaAutoResume({
    journal: {
      getRun: (runId: string) => {
        if (readError !== undefined) throw readError;
        return rows.get(runId);
      },
      listRunsByParentSession: (sessionId: string) =>
        [...rows.values()].filter((row) => row.parentSessionId === sessionId) as never,
    },
    parentSessionId: SESSION,
    subscribeRunSettled: (listener) => {
      listeners.push(listener);
      return () => {
        listeners.splice(listeners.indexOf(listener), 1);
      };
    },
    resume: async (runId) => {
      resumed.push(runId);
      if (options.resume !== undefined) return options.resume(runId);
      const row = rows.get(runId);
      if (row) rows.set(runId, { ...row, status: "running", stopReason: undefined } as RunRecord);
      return { ok: true, runId, status: "backgrounded" } as never;
    },
    clock,
    logger: logger as never,
  });
  /** Move the clock to at, firing due timers in order (ones scheduled mid-firing included). */
  const advanceTo = async (at: number) => {
    now = at;
    for (;;) {
      const due = timers.find((timer) => !timer.cancelled && timer.at <= now);
      if (due === undefined) break;
      due.cancelled = true;
      due.callback();
      await flush();
    }
    await flush();
  };
  const settle = (row: RunRecord) => {
    rows.set(row.runId, row);
    for (const listener of [...listeners]) listener({ runId: row.runId, liveRunCount: 0 });
  };
  /** The recorded event names (the event in the second argument of info / warn). */
  const events = () =>
    [...logger.info.mock.calls, ...logger.warn.mock.calls].map(
      (call) => (call[1] as { event?: string } | undefined)?.event,
    );
  return {
    advanceTo,
    events,
    failReads: (error: Error | undefined) => {
      readError = error;
    },
    listeners,
    logger,
    now: () => now,
    resumed,
    rows,
    service,
    settle,
    pendingTimers: () => timers.filter((timer) => !timer.cancelled),
  };
}

describe("workflow quota auto-resume", () => {
  it("resumes a run stopped by quota a margin after its reset time", async () => {
    const h = harness();
    const resetAt = h.now() + 2 * HOUR;
    h.settle(quotaStopped("run-a", resetAt));

    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS - 1);
    expect(h.resumed).toEqual([]);
    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a"]);
  });

  it("on start, resumes the session's quota-stopped runs that are due, and arms the rest", async () => {
    const base = Date.parse("2026-10-19T08:00:00.000Z");
    const h = harness([
      quotaStopped("run-due", base - HOUR),
      quotaStopped("run-later", base + HOUR),
      { ...quotaStopped("run-other-session", base - HOUR), parentSessionId: "sess-x" },
    ]);

    await h.advanceTo(base);
    expect(h.resumed).toEqual(["run-due"]);
    await h.advanceTo(base + HOUR + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-due", "run-later"]);
  });

  it("does nothing for a quota stop without a reset time, or a stop for another reason", async () => {
    const h = harness();
    h.settle(quotaStopped("run-no-reset", undefined));
    h.settle({
      ...quotaStopped("run-auth", h.now() + HOUR),
      failure: {
        code: "ProviderStop",
        message: "auth",
        providerStop: { kind: "auth", reason: "auth_failed", resetAt: h.now() + HOUR },
      },
    } as unknown as RunRecord);
    h.settle({ ...quotaStopped("run-user", h.now() + HOUR), stopReason: "user" } as RunRecord);

    await h.advanceTo(h.now() + 10 * HOUR);
    expect(h.resumed).toEqual([]);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("re-reads the row when the timer fires: a run resumed or amended meanwhile is left alone", async () => {
    const h = harness();
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    h.rows.set("run-a", { ...h.rows.get("run-a")!, stopReason: "superseded" } as RunRecord);

    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual([]);
  });

  it("does not resume again when the run stops on the same reset time", async () => {
    const h = harness();
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a"]);

    // The provider still refuses past the reset moment and reports the same moment: no more resume, or it would loop once a minute.
    h.settle(quotaStopped("run-a", resetAt));
    await h.advanceTo(h.now() + 10 * HOUR);
    expect(h.resumed).toEqual(["run-a"]);

    // The next window (the reset moment advanced) resumes as usual.
    const nextReset = h.now() + HOUR;
    h.settle(quotaStopped("run-a", nextReset));
    await h.advanceTo(nextReset + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a", "run-a"]);
  });

  // The lower bound raised by MR !3072 round-2 review SG-01: a quota stop returning a Retry-After of a few seconds, with the reset moment "advancing" every time,
  // is not stopped by the no-loop rule; the interval doubles each time with a cap, avoiding resuming once a minute and hitting quota once a minute.
  it("spaces repeated resumes of a run whose reset time keeps moving by seconds", async () => {
    const h = harness();
    const starts: number[] = [];
    let resetAt = h.now() + 5_000;
    h.settle(quotaStopped("run-a", resetAt));
    for (let round = 0; round < 6; round += 1) {
      // Advance to the next resume (minute by minute, at most two hours).
      const before = h.resumed.length;
      for (let step = 0; step < 120 && h.resumed.length === before; step += 1) {
        await h.advanceTo(h.now() + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
      }
      expect(h.resumed.length).toBe(before + 1);
      starts.push(h.now());
      // Right after resuming, quota is hit again, the provider again reporting "resets in 5 seconds".
      resetAt = h.now() + 5_000;
      h.settle(quotaStopped("run-a", resetAt));
    }
    const gaps = starts.slice(1).map((at, index) => at - starts[index]!);
    const minute = WORKFLOW_QUOTA_RESUME_MARGIN_MS;
    // From the second time on: 10, 20, 40 minutes, capped at 60 (advanced minute by minute, one-minute granularity allowed).
    expect(WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS).toBe(10 * minute);
    expect(WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS).toBe(60 * minute);
    const expected = [10, 20, 40, 60, 60].map((minutes) => minutes * minute);
    gaps.forEach((gap, index) => {
      expect(gap).toBeGreaterThanOrEqual(expected[index]!);
      expect(gap).toBeLessThanOrEqual(expected[index]! + minute);
    });
    expect(h.events()).toContain("dynamic_workflow.quota_resume.scheduled");
  });

  it("does not delay a real next quota window, hours later", async () => {
    const h = harness();
    const first = h.now() + HOUR;
    h.settle(quotaStopped("run-a", first));
    await h.advanceTo(first + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    for (const hours of [5, 10]) {
      const next = first + hours * HOUR;
      h.settle(quotaStopped("run-a", next));
      await h.advanceTo(next + WORKFLOW_QUOTA_RESUME_MARGIN_MS - 1);
      const before = h.resumed.length;
      await h.advanceTo(next + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
      expect(h.resumed.length).toBe(before + 1);
    }
  });

  it("keeps a reset more than 24 days away correct across the timer ceiling", async () => {
    const h = harness();
    const resetAt = h.now() + 30 * 24 * HOUR;
    h.settle(quotaStopped("run-monthly", resetAt));

    await h.advanceTo(h.now() + 25 * 24 * HOUR);
    expect(h.resumed).toEqual([]);
    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-monthly"]);
  });

  it("stops listening and cancels its timers on dispose", async () => {
    const h = harness();
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    h.service.dispose();
    expect(h.listeners).toHaveLength(0);

    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual([]);
  });

  it("logs and survives a refused resume", async () => {
    const warn = vi.fn();
    const rows = new Map([["run-a", quotaStopped("run-a", 0)]]);
    let fire: (() => void) | undefined;
    startWorkflowQuotaAutoResume({
      journal: { getRun: (runId: string) => rows.get(runId) },
      parentSessionId: SESSION,
      subscribeRunSettled: (listener) => {
        queueMicrotask(() => listener({ runId: "run-a", liveRunCount: 0 }));
        return () => {};
      },
      resume: async () => ({ ok: false, reason: "already_running" }) as never,
      clock: {
        now: () => WORKFLOW_QUOTA_RESUME_MARGIN_MS,
        schedule: (callback) => {
          fire = callback;
          return () => {};
        },
      },
      logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() } as never,
    });
    await Promise.resolve();
    fire?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalledWith(
      "Dynamic workflow quota auto-resume was refused",
      expect.objectContaining({ reason: "already_running", runId: "run-a" }),
    );
  });

  // CR-01: journal read failures in the timer callback and the settlement subscription are only logged, this round does not resume, and the exception never escapes the callback.
  it("survives a journal read that throws when the timer fires", async () => {
    const h = harness();
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    h.failReads(new Error(`SQLITE_MISUSE: database is closed ${"x".repeat(2_000)}`));

    await expect(h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS)).resolves.toBeUndefined();
    expect(h.resumed).toEqual([]);
    expect(h.pendingTimers()).toHaveLength(0);
    const readFailed = h.logger.warn.mock.calls.find(
      (call) =>
        (call[1] as { event?: string }).event === "dynamic_workflow.quota_resume.read_failed",
    );
    expect(readFailed?.[1]).toMatchObject({ runId: "run-a" });
    // The error text in the log is truncated: a storage exception may carry a very long context.
    const message = (readFailed?.[1] as { errorMessage: string }).errorMessage;
    expect(message.startsWith("SQLITE_MISUSE")).toBe(true);
    expect(message.length).toBeLessThanOrEqual(501);
  });

  it("survives a journal read that throws on run-settled", () => {
    const h = harness();
    h.failReads(new Error("database is closed"));
    expect(() => h.settle(quotaStopped("run-a", h.now() + HOUR))).not.toThrow();
    expect(h.pendingTimers()).toHaveLength(0);
    expect(h.events()).toContain("dynamic_workflow.quota_resume.read_failed");
  });

  // SG-01: bounded make-up on a transient refusal (already_running) or a resume throw; other refusals get no make-up.
  it("retries after a transient refusal and resumes", async () => {
    let calls = 0;
    const h = harness([], {
      resume: async (runId) => {
        calls += 1;
        if (calls === 1) return { ok: false, reason: "already_running" };
        return { ok: true, runId };
      },
    });
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));

    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a"]);
    expect(h.events()).toContain("dynamic_workflow.quota_resume.retry_scheduled");
    await h.advanceTo(resetAt + 2 * WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a", "run-a"]);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("retries a resume that throws a bounded number of times, then gives up", async () => {
    const h = harness([], {
      resume: async () => {
        throw new Error("execution boundary failed");
      },
    });
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));

    await stepThrough(h, resetAt, 10);
    expect(h.resumed).toHaveLength(1 + WORKFLOW_QUOTA_RESUME_RETRY_LIMIT);
    expect(h.events()).toContain("dynamic_workflow.quota_resume.gave_up");
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("does not retry a refusal that says the run cannot be resumed", async () => {
    const h = harness([], {
      resume: async () => ({ ok: false, reason: "not_resumable" }),
    });
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));

    await stepThrough(h, resetAt, 10);
    expect(h.resumed).toEqual(["run-a"]);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("re-reads the row on a retry: a run that started meanwhile is left alone", async () => {
    const rows: { current?: Map<string, RunRecord> } = {};
    const h = harness([], {
      resume: async (runId) => {
        // The user clicked resume at the same moment: the run is already in flight, and the auto-resume is refused as already_running.
        const row = rows.current!.get(runId)!;
        rows.current!.set(runId, { ...row, status: "running", stopReason: undefined } as RunRecord);
        return { ok: false, reason: "already_running" };
      },
    });
    rows.current = h.rows;
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));

    await stepThrough(h, resetAt, 10);
    expect(h.resumed).toEqual(["run-a"]);
    expect(h.pendingTimers()).toHaveLength(0);
  });

  it("drops a pending retry when the run stops again on the same reset time", async () => {
    const rows: { current?: Map<string, RunRecord> } = {};
    const h = harness([], {
      resume: async (runId) => {
        // resume errored, but the run actually started (say, the re-arm tracking step failed).
        const row = rows.current!.get(runId)!;
        rows.current!.set(runId, { ...row, status: "running", stopReason: undefined } as RunRecord);
        throw new Error("track failed");
      },
    });
    rows.current = h.rows;
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.pendingTimers()).toHaveLength(1);

    // Before the make-up time arrives, the run stops again in the same window: not advanced, the make-up withdrawn with it, no second quota hit.
    h.settle(quotaStopped("run-a", resetAt));
    expect(h.pendingTimers()).toHaveLength(0);
    await stepThrough(h, resetAt, 10);
    expect(h.resumed).toEqual(["run-a"]);
  });

  it("does not schedule a retry when disposed while a resume is in flight", async () => {
    let refuse: ((result: DynamicWorkflowRunResumeResult) => void) | undefined;
    const h = harness([], {
      resume: () =>
        new Promise((resolve) => {
          refuse = resolve;
        }),
    });
    const resetAt = h.now() + HOUR;
    h.settle(quotaStopped("run-a", resetAt));
    await h.advanceTo(resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS);
    expect(h.resumed).toEqual(["run-a"]);

    h.service.dispose();
    refuse?.({ ok: false, reason: "already_running" });
    await flush();
    expect(h.pendingTimers()).toHaveLength(0);
  });
});
