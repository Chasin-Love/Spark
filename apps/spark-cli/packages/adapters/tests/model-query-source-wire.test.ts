import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelNetworkStatusEvent, ModelRequestSessionType } from "@spark/contracts";
import { TestAiSdkModelAdapter, TestProviderConfigFixture } from "./test-provider-config.js";
import { executeAdapterGenerateText, executeAdapterStreamText } from "./test-adapter-model.js";

// Attribution headers are off by default (Decision 1); these tests cover the opt-in path.
process.env.SPARK_SEND_ATTRIBUTION_HEADERS = "1";

const QUERY_SOURCE_HEADER = "x-forge-query-source";
const CAPTURE_ERROR = "query source captured";
afterEach(() => vi.unstubAllGlobals());
const providerKinds = ["anthropic", "openai", "openai-compatible"] as const;
const querySources = [
  "main_turn",
  "subagent",
  "compact",
  "session_title",
  "goal_summary_title",
  "project_memory_extract",
  "project_memory_dream",
  "project_memory_recall",
  "future.source:v2-test",
] as const;

describe.each(providerKinds)("%s query source HTTP header", (providerKind) => {
  it.each([false, true])("side_chat 与请求用途分别透传，streaming=%s", async (streaming) => {
    const { adapter, requests } = createCapture(providerKind);
    const sources = ["main_turn", "compact", "session_title", "project_memory_recall"];
    for (const source of sources) {
      await captureCall(adapter, source, streaming, [], "side_chat");
    }
    expect(
      requests.map((request) => [
        request.headers.get("x-forge-session-type"),
        request.headers.get(QUERY_SOURCE_HEADER),
      ]),
    ).toEqual(sources.map((source) => ["side_chat", source]));
  });

  it.each([false, true])("透传各用途并隔离并发调用，streaming=%s", async (streaming) => {
    const { adapter, requests } = createCapture(providerKind);
    await Promise.all(
      querySources.map((querySource) => captureCall(adapter, querySource, streaming)),
    );

    expect(requests).toHaveLength(querySources.length);
    expect(requests.map((request) => request.headers.get(QUERY_SOURCE_HEADER)).sort()).toEqual(
      [...querySources].sort(),
    );
    for (const request of requests) {
      const source = request.headers.get(QUERY_SOURCE_HEADER);
      expect(request.headers.get("x-session-id")).toBe(source);
      expect(request.headers.get("x-forge-session-type")).toBe("main");
      expect(request.headers.get("x-static-marker")).toBe("preserved");
      expect(await request.json()).not.toHaveProperty("querySource");
    }
  });

  it.each([false, true])("缺失或非法来源不能回退到静态 header，streaming=%s", async (streaming) => {
    const { adapter, requests } = createCapture(providerKind);
    const invalidSources = [
      undefined,
      "",
      "   ",
      "compact\r\nx-injected: yes",
      "记忆",
      "a".repeat(129),
      42,
    ];
    for (const querySource of invalidSources) await captureCall(adapter, querySource, streaming);

    expect(requests).toHaveLength(invalidSources.length);
    expect(requests.every((request) => !request.headers.has(QUERY_SOURCE_HEADER))).toBe(true);
  });

  it.each([false, true])("其他归因头保持既有 SDK 合并行为，streaming=%s", async (streaming) => {
    const staticHeaders = {
      "X-Request-ID": "static-request",
      "X-Session-ID": "static-session",
      "X-Forge-Session-Type": "other",
      "X-Forge-Trace-ID": "static-trace",
    };
    const events: ModelNetworkStatusEvent[] = [];
    const { adapter, requests } = createCapture(providerKind, false, staticHeaders);
    await captureCall(adapter, "compact", streaming, events);

    expect(requests).toHaveLength(1);
    const started = events.find((event) => event.type === "model_request_started")!;
    expect(started).toBeDefined();
    // Measured with HEAD: the streaming and non-streaming case-conflict results of the SDK differ; this feature only normalizes query-source.
    const expectedHeaders = streaming
      ? staticHeaders
      : {
          "X-Request-ID": started.requestId,
          "X-Session-ID": "compact",
          "X-Forge-Session-Type": "main",
          "X-Forge-Trace-ID": started.traceId,
        };
    for (const [name, value] of Object.entries(expectedHeaders)) {
      expect(requests[0]!.headers.get(name)).toBe(value);
    }
    expect(requests[0]!.headers.get(QUERY_SOURCE_HEADER)).toBe("compact");
  });

  it.each([false, true])(
    "去掉首尾空白，重试保持来源且 request id 更新，streaming=%s",
    async (streaming) => {
      const events: ModelNetworkStatusEvent[] = [];
      const { adapter, requests } = createCapture(providerKind, true);
      await captureCall(adapter, "  compact  ", streaming, events);

      expect(requests).toHaveLength(2);
      expect(requests.map((request) => request.headers.get(QUERY_SOURCE_HEADER))).toEqual([
        "compact",
        "compact",
      ]);
      expect(requests[0]!.headers.get("x-request-id")).not.toBe(
        requests[1]!.headers.get("x-request-id"),
      );
      expect(events.filter((event) => event.type === "model_request_started")).toHaveLength(2);
    },
  );
});

function createCapture(
  providerKind: (typeof providerKinds)[number],
  retry = false,
  headers: Record<string, string> = {},
) {
  const requests: Request[] = [];
  const transport: typeof fetch = async (input, init) => {
    requests.push(new Request(input, init));
    return Response.json(
      { type: "error", error: { type: "invalid_request_error", message: CAPTURE_ERROR } },
      { status: retry && requests.length === 1 ? 503 : 400 },
    );
  };
  vi.stubGlobal("fetch", transport);
  const registry = new TestProviderConfigFixture({
    env: {},
    defaultHeaders: { "X-Forge-Query-Source": "stale_default" },
    providers: {
      fixture: {
        kind: providerKind,
        apiKey: "fake-key",
        baseURL: "https://provider.example.test/v1",
        headers: {
          "x-forge-query-source": "stale_provider",
          "x-static-marker": "preserved",
          ...headers,
        },
      },
    },
  });
  const adapter = new TestAiSdkModelAdapter({
    registry,
    retry: { baseDelayMs: 0, maxDelayMs: 0, jitter: false, maxAttempts: retry ? 2 : 1 },
  });
  return { adapter, requests };
}

async function captureCall(
  adapter: TestAiSdkModelAdapter,
  querySource: unknown,
  streaming: boolean,
  events: ModelNetworkStatusEvent[] = [],
  sessionType: ModelRequestSessionType = "main",
) {
  const request = {
    providerId: "fixture" as never,
    modelId: "model-a" as never,
    modelRequestSessionType: sessionType,
    messages: [{ role: "user" as const, content: "header capture" }],
    metadata: {
      querySource,
      sessionId:
        typeof querySource === "string" && querySource.trim()
          ? `sess_${querySource.trim().replace(/[^a-zA-Z0-9_.:-]/gu, "_")}`
          : "sess_missing",
      // The transcript switch of Memory must not block request-header propagation.
      skipTranscript: true,
    },
    statusSink: {
      publish: (event: ModelNetworkStatusEvent) => {
        events.push(event);
      },
    },
  };
  const send = async () => {
    if (streaming) {
      for await (const _event of executeAdapterStreamText(adapter, request)) {
        // Consumes until the expected capture error returned by the transport.
      }
    } else {
      await executeAdapterGenerateText(adapter, request);
    }
  };
  await expect(send()).rejects.toThrow("Provider rejected the model request.");
}
