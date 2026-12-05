/**
 * Prebuilt fault programs (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Verification").
 *
 * All pure functions: only arrival ordinal, in-flight count, conversation progress; no randomness. The matrix row names (B1-B17) map one-to-one
 * to the programs here; flip behaviors (B15/B16) live elsewhere - the test calls `server.setProgram(healthy())` directly.
 */

import type { FaultProgram, Verdict } from "./fake-provider-server.js";

/** A verdict with a status code; prebuilt constants are labeled with it, so rewrites like `{ ...BUSY_3008, code }` keep type narrowing. */
export type StatusVerdict = Extract<Verdict, { kind: "status" }>;

/** Retry-After on 429 pinned to 20ms by default: the runner prefers a "reasonable" retry-after-ms, turning rate-limit waits into known small numbers. */
const DEFAULT_RETRY_AFTER_MS = 20;

export const SERVE: Verdict = { kind: "serve" };

/** The Start Plan user-level concurrency cap: a retry inside workflow, not a termination. */
export const BUSY_3008: StatusVerdict = {
  kind: "status",
  status: 429,
  code: "3008",
  message: "user concurrency limit exceeded",
  headers: { "retry-after-ms": String(DEFAULT_RETRY_AFTER_MS) },
};

/** Stop set: authentication invalid. */
export const AUTH_401: StatusVerdict = {
  kind: "status",
  status: 401,
  code: "1006",
  message: "token expired",
};

/** Stop set: the five-hour usage cap, with a 120s Retry-After (the notification resetAt is computed from it). */
export const QUOTA_1308: StatusVerdict = {
  kind: "status",
  status: 429,
  code: "1308",
  message: "usage cap reached for the current 5-hour window",
  headers: { "retry-after": "120" },
};

/** Stop set: the model not in the plan. */
export const MODEL_NOT_FOUND_3006: StatusVerdict = {
  kind: "status",
  status: 404,
  code: "3006",
  message: "model not available in current plan",
};

/** Stop set: the request itself illegal. */
export const INVALID_REQUEST_3001: StatusVerdict = {
  kind: "status",
  status: 400,
  code: "3001",
  message: "invalid request parameters",
};

/** An unknown business code the classifier judges non-retryable: policy-table decision 10 - not in the Stop set means retry internally. */
export const UNKNOWN_1314: StatusVerdict = {
  kind: "status",
  status: 429,
  code: "1314",
  message: "unknown business condition",
  headers: { "retry-after-ms": String(DEFAULT_RETRY_AFTER_MS) },
};

/** B1: always admit. */
export function healthy(): FaultProgram {
  return () => SERVE;
}

/** How long a gate-admitted request lingers in the server: the canned answer itself is instant, and without lingering there is never overlap. */
const DEFAULT_GATE_HOLD_MS = 30;

/**
 * B2: reject when the in-flight count (excluding self) reaches limit - the semantics of a real concurrency cap. Admitted requests linger holdMs
 * before answering (in-flight counted from arrival), otherwise instant answers leave concurrent subagents almost never overlapping, voiding the gate.
 */
export function gate(
  limit: number,
  options: { code?: string; holdMs?: number } = {},
): FaultProgram {
  const verdict: StatusVerdict = { ...BUSY_3008, code: options.code ?? "3008" };
  const served: Verdict = { kind: "delay", ms: options.holdMs ?? DEFAULT_GATE_HOLD_MS, next: SERVE };
  return (request) => (request.inFlight >= limit ? verdict : served);
}

/** B3/B4/B14: the first n arriving requests get this status code, afterwards admitted. */
export function failFirst(
  n: number,
  status: number,
  options: { code?: string; message?: string; retryAfterMs?: number } = {},
): FaultProgram {
  const retryAfterMs = options.retryAfterMs ?? (status === 429 ? DEFAULT_RETRY_AFTER_MS : undefined);
  const verdict: Verdict = {
    kind: "status",
    status,
    ...(options.code === undefined ? {} : { code: options.code }),
    ...(options.message === undefined ? {} : { message: options.message }),
    ...(retryAfterMs === undefined ? {} : { headers: { "retry-after-ms": String(retryAfterMs) } }),
  };
  return (request) => (request.ordinal <= n ? verdict : SERVE);
}

/** B5-B9: requests whose ordinal is divisible by k take this verdict. */
export function everyKth(k: number, verdict: Verdict): FaultProgram {
  return (request) => (request.ordinal % k === 0 ? verdict : SERVE);
}

/** B8b: the first n streaming requests are all cut after visible output, afterwards admitted. */
export function cutVisibleUntil(n: number): FaultProgram {
  const verdict: Verdict = { kind: "cut", after: "visible" };
  return (request) => (request.ordinal <= n && request.stream ? verdict : SERVE);
}

/** B10-B13 / B16 / B17: every request takes the same verdict. */
export function always(verdict: Verdict): FaultProgram {
  return () => verdict;
}
