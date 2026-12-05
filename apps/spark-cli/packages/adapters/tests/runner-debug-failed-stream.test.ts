import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordStreamTextDebug } from "../src/model/runner-debug.js";
import type {
  AiSdkModelTextRequest,
  AiSdkStreamTextOptions,
  AiSdkStreamTextResult,
  ResolvedAiSdkModel,
} from "../src/model/runner-runtime.js";

// Regression (2026-07-06, root cause of the v4 stop failure): after user stop / sendQueuedNow preemptively aborts a streaming request,
// the request/response aggregation promise of AI SDK StreamTextResult never settles (the stream is abandoned midway).
// If the failure path of recordStreamTextDebug awaits these aggregations unboundedly, the catch of runStreamText deadlocks,
// TurnCancelled cannot propagate, and the turn never closes (e2e: conversation-session-v4-vertical-slice / v4-sendnow).
// The failure path must wait with a bound: even when the aggregation never settles, it must return within the timeout window and finish recording.
describe("recordStreamTextDebug failed-stream aggregate settling", () => {
  let debugDir: string;

  beforeEach(async () => {
    debugDir = await mkdtemp(join(tmpdir(), "zcode-model-io-debug-"));
  });

  afterEach(async () => {
    await rm(debugDir, { recursive: true, force: true });
  });

  const resolved = {
    modelId: "test-model",
    providerId: "test-provider",
    baseURL: "https://api.example.test",
    headers: {},
    providerKind: "anthropic",
  } as unknown as ResolvedAiSdkModel;

  const request = {
    messages: [],
    metadata: { sessionId: "sess-runner-debug-abort" },
  } as unknown as AiSdkModelTextRequest;

  const options = {
    messages: [],
    headers: {},
  } as unknown as AiSdkStreamTextOptions;

  it("resolves within the bounded window when aborted stream aggregates never settle", async () => {
    const neverSettles = new Promise<never>(() => {});
    const result = {
      request: neverSettles,
      response: neverSettles,
    } as unknown as AiSdkStreamTextResult;

    const startedAt = Date.now();
    await recordStreamTextDebug({
      attempt: 1,
      debugDir,
      error: new Error("v4 session stopped"),
      isDev: true,
      normalizedToolCalls: [],
      options,
      recordModelIO: true,
      request,
      requestId: "req-abort-1",
      resolved,
      result,
      startedAt,
    });
    const elapsedMs = Date.now() - startedAt;

    // Bounded wait (1s window) + a small margin; with an unbounded wait this would time out forever.
    expect(elapsedMs).toBeLessThan(5_000);

    // Even when the aggregation is unavailable, the failure record itself should still land on disk (error + fallback request body).
    const files = await readdir(debugDir);
    expect(files.length).toBe(1);
    const content = await readFile(join(debugDir, files[0]!), "utf8");
    const record = JSON.parse(content.trim()) as {
      error?: { message?: string };
      type?: string;
    };
    expect(record.type).toBe("model_io");
    expect(record.error?.message).toBe("v4 session stopped");
  }, 10_000);

  it("still records settled aggregates on the failed path", async () => {
    const result = {
      request: Promise.resolve({ body: { model: "test-model" } }),
      response: Promise.resolve({ id: "resp-1", headers: {}, modelId: "test-model" }),
    } as unknown as AiSdkStreamTextResult;

    await recordStreamTextDebug({
      attempt: 1,
      debugDir,
      error: new Error("provider 500"),
      isDev: true,
      normalizedToolCalls: [],
      options,
      recordModelIO: true,
      request,
      requestId: "req-failed-1",
      resolved,
      result,
      startedAt: Date.now(),
    });

    const files = await readdir(debugDir);
    expect(files.length).toBe(1);
    const content = await readFile(join(debugDir, files[0]!), "utf8");
    const record = JSON.parse(content.trim()) as {
      response?: { responseId?: string };
    };
    expect(record.response?.responseId).toBe("resp-1");
  });
});
