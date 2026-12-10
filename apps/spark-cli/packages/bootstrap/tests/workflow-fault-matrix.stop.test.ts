// ============================================================
// Fault matrix - Stop-set rows (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md: B10-B13)
// ============================================================
// The shared expectation of these rows is **stopped(provider)**: deterministic model-side errors stop the run like a cancel,
// sibling subagents aborted immediately, settlement carrying the full `providerStop` payload (the notification copy is its pure function).
// Correspondence to the terminal-states policy table: auth / quota / model_unavailable / invalid_request.

import type { ModelNetworkStatusEvent } from "@spark/contracts";
import type { FaultProgram, Verdict } from "./helpers/fake-provider-server.js";
import { WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE } from "@spark/adapters/model";
import { describe, expect, it } from "vitest";
import {
  startFakeProviderServer,
  type FakeProviderServer,
} from "./helpers/fake-provider-server.js";
import {
  AUTH_401,
  INVALID_REQUEST_3001,
  MODEL_NOT_FOUND_3006,
  QUOTA_1308,
  SERVE,
  UNKNOWN_1314,
  always,
  type StatusVerdict,
} from "./helpers/fault-programs.js";
import {
  FAULT_CELL_DEFAULT_CONCURRENCY,
  assertCommonInvariants,
  pause,
  runFaultCell,
  type FaultCellObservation,
} from "./helpers/fault-matrix.js";
import {
  CELL_TIMEOUT_MS,
  POST_SETTLE_GRACE_MS,
  cellName,
  cells,
  type CellCoordinate,
} from "./helpers/fault-matrix-cells.js";
import { FAULT_MODEL_ID, FAULT_PROVIDER_ID } from "./helpers/fault-provider-model.js";

/** The ceiling from the first Stop-set response to run settlement: the sibling abort must be immediate, not waiting out a backoff. */
const STOP_LATENCY_MS = 2_000;

interface StopRow {
  id: string;
  title: string;
  verdict: StatusVerdict;
  kind: "auth" | "quota" | "model_unavailable" | "invalid_request";
  quick: CellCoordinate[];
  fullOnly: CellCoordinate[];
}

const STOP_ROWS: StopRow[] = [
  {
    id: "B10",
    title: "认证失效 401/1006",
    verdict: AUTH_401,
    kind: "auth",
    quick: [{ shape: "W4" }, { shape: "W4", apiFormat: "openai-chat-completions" }],
    fullOnly: [{ shape: "W16" }],
  },
  {
    id: "B11",
    title: "五小时用量上限 429/1308（带 Retry-After）",
    verdict: QUOTA_1308,
    kind: "quota",
    quick: [{ shape: "W4" }],
    fullOnly: [],
  },
  {
    id: "B12",
    title: "模型不在套餐里 404/3006",
    verdict: MODEL_NOT_FOUND_3006,
    kind: "model_unavailable",
    quick: [{ shape: "W4" }],
    fullOnly: [],
  },
  {
    id: "B13",
    title: "请求不合法 400/3001",
    verdict: INVALID_REQUEST_3001,
    kind: "invalid_request",
    quick: [{ shape: "W4" }],
    fullOnly: [],
  },
];

async function runCell(
  server: FakeProviderServer,
  cell: CellCoordinate,
): Promise<FaultCellObservation> {
  const observation = await runFaultCell({
    server,
    shape: cell.shape,
    apiFormat: cell.apiFormat ?? "anthropic-messages",
  });
  await pause(POST_SETTLE_GRACE_MS);
  return observation;
}

for (const row of STOP_ROWS) {
  describe(`fault matrix · ${row.id} always(${row.verdict.status}/${row.verdict.code}) — ${row.title}`, () => {
    it.each(cells(row.quick, row.fullOnly).map((cell) => [cellName(cell), cell] as const))(
      "%s：stopped(provider)，providerStop 载荷齐全，兄弟立即被 abort，停下后零请求",
      async (_name, cell) => {
        const server = await startFakeProviderServer({ program: always(row.verdict) });
        try {
          const obs = await runCell(server, cell);
          assertCommonInvariants(obs, { status: "stopped", stopReason: "provider", server });

          // The settlement payload: ProviderStop + every field the notification copy needs.
          expect(obs.settlement.status).toBe("stopped");
          if (obs.settlement.status !== "stopped") return;
          expect(obs.settlement.error?.code).toBe("ProviderStop");
          const details = obs.settlement.error?.providerStop;
          expect(details?.kind).toBe(row.kind);
          expect(details?.providerId).toBe(FAULT_PROVIDER_ID);
          expect(details?.modelId).toBe(FAULT_MODEL_ID);
          expect(details?.providerCode).toBe(row.verdict.code);
          expect(details?.subagent).toMatch(/^actor#/u);
          expect(details?.subagentName).toBeTruthy();
          expect(details?.rawMessage).toContain(row.verdict.message);
          if (row.kind === "quota") {
            // Retry-After: 120 -> resetAt is about the arrival moment of the first 429 + 120 s.
            const firstAt = server.requests[0]?.at ?? 0;
            expect(details!.resetAt! - firstAt).toBeGreaterThanOrEqual(110_000);
            expect(details!.resetAt! - firstAt).toBeLessThanOrEqual(130_000);
          } else {
            expect(details?.resetAt).toBeUndefined();
          }

          // The journal and the event stream say the same thing.
          const run = obs.journal.getRun(obs.runId);
          expect(run?.status).toBe("stopped");
          expect(run?.stopReason).toBe("provider");
          expect(run?.failure?.code).toBe("ProviderStop");
          const settled = obs.events.filter((event) => event.type === "run-settled");
          expect(settled).toHaveLength(1);
          expect(settled[0]).toMatchObject({ status: "stopped", stopReason: "provider" });

          // Siblings aborted immediately: the Stop-set response count <= the in-flight ceiling at that moment (the simultaneously arriving batch),
          // not one hit per subagent; from the first response to settlement <= STOP_LATENCY_MS.
          const stopResponses = server.requests.filter(
            (entry) => entry.verdict.kind === "status" && entry.servedStatus === row.verdict.status,
          );
          expect(stopResponses.length).toBeGreaterThan(0);
          expect(stopResponses.length).toBeLessThanOrEqual(FAULT_CELL_DEFAULT_CONCURRENCY);
          expect(obs.settledAt - stopResponses[0]!.at).toBeLessThanOrEqual(STOP_LATENCY_MS);
          // Not one logical request succeeded: the Stop set stops at the first request.
          expect(server.requests.every((entry) => entry.verdict.kind === "status")).toBe(true);
          // Every Stop-set response is reported as a non-retryable failure, with no retry_scheduled; aborted siblings
          // report `reason:"cancelled"` (the cancel echo, carrying no business code).
          const failed = obs.statusEvents.filter(
            (event): event is Extract<ModelNetworkStatusEvent, { type: "model_request_failed" }> =>
              event.type === "model_request_failed",
          );
          // A sibling in the same in-flight batch may already hold a Stop-set response yet only be seen by the runner after the abort, when it
          // reports cancelled - so the business-code failure count is >= 1 and <= the Stop-set response count, not necessarily equal.
          const providerFailed = failed.filter((event) => event.reason !== "cancelled");
          expect(providerFailed.length).toBeGreaterThan(0);
          expect(providerFailed.length).toBeLessThanOrEqual(stopResponses.length);
          expect(failed.every((event) => event.retryable === false)).toBe(true);
          expect(
            providerFailed.every((event) => event.providerErrorCode === row.verdict.code),
          ).toBe(true);
          expect(obs.statusEvents.some((event) => event.type === "model_retry_scheduled")).toBe(
            false,
          );
          expect(obs.governor.snapshot(obs.key)?.inFlight ?? 0).toBe(0);
          // The Stop set is not a concurrency signal: the bucket neither drops cap nor cools down; resume (after quota recovery) admits the same model immediately,
          // instead of silently waiting at the gate until the quota window Retry-After points to ends.
          const snapshot = obs.governor.snapshot(obs.key);
          expect(snapshot?.cooldownUntil).toBeUndefined();
          expect(snapshot?.cap).toBe(snapshot?.initial);
          const resumed = obs.governor.tryAdmit("resumed-run", obs.key);
          expect(resumed).toBeDefined();
          resumed?.release();
        } finally {
          await server.close();
        }
      },
      CELL_TIMEOUT_MS,
    );
  });
}

// B14b (2026-10-19): a business code the classifier does not know kept failing. It used to retry forever (decision 10), and a deterministic server-side
// rejection (the 1113 of 2026-10-16) hung the run forever; now it stops when it appears consecutively for the Nth time within the same request, kind other,
// resumable. B14 (succeeding after several failures) is unaffected: there no request reaches N consecutive times.
describe(`fault matrix · B14b always(${UNKNOWN_1314.status}/${UNKNOWN_1314.code}) — 未知业务码连续失败到上限即停`, () => {
  it(
    "W4：在内重试到上限后 stopped(provider)，kind other，带业务码与原文",
    async () => {
      const server = await startFakeProviderServer({ program: always(UNKNOWN_1314) });
      try {
        const obs = await runCell(server, { shape: "W4" });
        assertCommonInvariants(obs, { status: "stopped", stopReason: "provider", server });

        expect(obs.settlement.status).toBe("stopped");
        if (obs.settlement.status !== "stopped") return;
        expect(obs.settlement.error?.code).toBe("ProviderStop");
        const details = obs.settlement.error?.providerStop;
        expect(details?.kind).toBe("other");
        expect(details?.providerCode).toBe(UNKNOWN_1314.code);
        expect(details?.rawMessage).toContain(UNKNOWN_1314.message);
        expect(details?.resetAt).toBeUndefined();

        // Retried internally first: at least one request was tried to the cap, queueing retries in between.
        expect(server.requests.length).toBeGreaterThanOrEqual(
          WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE,
        );
        expect(statusCountOf(obs, "model_retry_scheduled")).toBeGreaterThanOrEqual(
          WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE - 1,
        );
        // The stopping occurrence is reported as a non-retryable failure, carrying that business code.
        const finalFailures = obs.statusEvents.filter(
          (event): event is Extract<ModelNetworkStatusEvent, { type: "model_request_failed" }> =>
            event.type === "model_request_failed" &&
            event.retryable === false &&
            event.reason !== "cancelled",
        );
        expect(finalFailures.length).toBeGreaterThan(0);
        expect(finalFailures.every((event) => event.providerErrorCode === UNKNOWN_1314.code)).toBe(
          true,
        );
        expect(obs.journal.getRun(obs.runId)?.stopReason).toBe("provider");
      } finally {
        await server.close();
      }
    },
    CELL_TIMEOUT_MS,
  );
});

// B14c / B14d (MR !3072 review CR-02): what is counted is **consecutive** unknown business codes, not attempt counts. A network error in between
// restarts the count from zero, so neither mixed sequence below should stop, and the run completes as usual. W1 has only one subagent, so the arrival ordinal is the first
// request attempt ordinal.
const RESET: Verdict = { kind: "reset" };
const MIXED_ROWS: { id: string; title: string; program: FaultProgram; unknownCount: number }[] = [
  {
    id: "B14c",
    title: "9 次网络错误后一次未知业务码",
    program: ({ ordinal }) =>
      ordinal < WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE
        ? RESET
        : ordinal === WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE
          ? UNKNOWN_1314
          : SERVE,
    unknownCount: 1,
  },
  {
    id: "B14d",
    title: "未知业务码与网络错误交替",
    program: ({ ordinal }) =>
      ordinal > 2 * WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE
        ? SERVE
        : ordinal % 2 === 1
          ? UNKNOWN_1314
          : RESET,
    unknownCount: WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE,
  },
];

for (const row of MIXED_ROWS) {
  describe(`fault matrix · ${row.id} ${row.title} — 未知业务码不连续，不停`, () => {
    it(
      "W1：在内重试后 completed",
      async () => {
        const server = await startFakeProviderServer({ program: row.program });
        try {
          const obs = await runCell(server, { shape: "W1" });
          assertCommonInvariants(obs, { status: "completed", server });
          const unknown = server.requests.filter(
            (entry) => entry.verdict.kind === "status" && entry.verdict.code === UNKNOWN_1314.code,
          );
          expect(unknown).toHaveLength(row.unknownCount);
          // The first request attempted at least N times (it does not stop even at the attempt cap).
          expect(server.requests.length).toBeGreaterThan(
            WORKFLOW_UNRECOGNIZED_CODE_MAX_CONSECUTIVE,
          );
        } finally {
          await server.close();
        }
      },
      CELL_TIMEOUT_MS,
    );
  });
}

function statusCountOf(obs: FaultCellObservation, type: ModelNetworkStatusEvent["type"]): number {
  return obs.statusEvents.filter((event) => event.type === type).length;
}
