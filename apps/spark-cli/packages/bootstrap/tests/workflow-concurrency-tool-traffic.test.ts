/**
 * The v3 regression scenario (docs/dynamic-workflow/concurrency.md "Where the port is bound"): the deep-research shape -
 * 6 subagents each sending 1 turn request + 3 parallel tool-side requests, all admitted through the runtime layer (decisions 42/43),
 * the provider 429ing beyond 8 concurrency. Three things pinned: the provider-observed in-flight never exceeds the governor cap; the first 429 immediately
 * cuts cap (no more one-minute blind spot of "the governor cannot see tool traffic"); queued requests emit queued / admitted (decision 44).
 * Real governor + real adapter runner + fake provider; each subagent admission port goes through the driver narrow wrapper.
 */

import { describe, expect, it } from "vitest";
import {
  ModelRetryBudget,
  runWithModelInvocationContext,
  type ModelNetworkStatusEvent,
  type ModelRequestAdmission,
  type ModelStatusSink,
} from "@spark/contracts";
import {
  AiSdkModelAdapter,
  ProviderBusinessError,
  type AiSdkModelRuntime,
} from "@spark/adapters/model";
import {
  ApiKeyAccessConfig,
  ModelConfig,
  ModelInputFormatConfig,
  ModelOptionSpecsConfig,
  ModelOutputFormatConfig,
  ModelPropertiesConfig,
  ProviderApiConfig,
  ProviderConfig,
  type RegistryModelConfig,
  type RegistryProviderConfig,
} from "@spark/provider";
import { createActorModelActivity } from "../src/app/workflow-driver-concurrency.js";
import {
  createWorkflowConcurrencyGovernor,
  workflowConcurrencyKey,
} from "../src/app/workflow-concurrency-governor.js";

const DEFAULT_CONCURRENCY = 13;
const PROVIDER_LIMIT = 8;
const ACTORS = 6;
const TOOL_REQUESTS_PER_ACTOR = 3;

/** After the provider refactor the adapter only eats a complete single Provider/Model Config; here a minimal fake provider is hand-assembled. */
function testProviderConfig(providerId: string): RegistryProviderConfig {
  return new ProviderConfig({
    access: new ApiKeyAccessConfig({ apiKey: "test-api-key" }),
    api: new ProviderApiConfig({
      baseUrl: "https://adapter.test/v1",
      type: "openai-chat-completions",
    }),
    builtinModelIds: [],
    enabled: true,
    id: providerId,
    personalModelIds: [],
    name: providerId,
    visibility: "visible",
  }) as RegistryProviderConfig;
}

function testModelConfig(): RegistryModelConfig {
  return new ModelConfig({
    enabled: true,
    properties: new ModelPropertiesConfig({
      requiresMfjsToolSchema: false,
      contextWindow: 200_000,
      inputFormat: new ModelInputFormatConfig({
        supportsText: true,
        supportsImage: false,
        supportsVideo: false,
        supportsAudio: false,
        supportsPdf: false,
      }),
      outputFormat: new ModelOutputFormatConfig({ supportsText: true }),
      supportsToolCall: true,
      supportsJsonSchemaOutput: true,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: true,
    }),
    optionSpecs: new ModelOptionSpecsConfig({
      maxOutputTokens: { max: 1_000_000, map: '{"max_completion_tokens": maxOutputTokens}' },
      reasoningLevel: { values: ["disabled"], map: "{}" },
    }),
  }) as RegistryModelConfig;
}

function usage(n: number) {
  return {
    inputTokens: n,
    outputTokens: n,
    totalTokens: 2 * n,
    inputTokenDetails: {
      noCacheTokens: n,
      cacheReadTokens: undefined,
      cacheWriteTokens: undefined,
    },
    outputTokenDetails: { textTokens: n, reasoningTokens: undefined },
  };
}

describe("workflow concurrency — 工具侧模型请求也过闸门（v3 决策 42/43/44）", () => {
  it("6 子代理 × (1 turn + 3 工具请求)：provider 在飞 ≤ cap，首个 429 即砍，排队者发 queued/admitted", async () => {
    const governor = createWorkflowConcurrencyGovernor({ defaultConcurrency: DEFAULT_CONCURRENCY });
    const key = workflowConcurrencyKey({ providerId: "prov", modelId: "alpha" } as never);

    let inFlight = 0;
    let maxInFlight = 0;
    let rateLimited = 0;
    let capAtFirst429: number | undefined;
    const capAboveProviderObserved: number[] = [];
    const runtime: AiSdkModelRuntime = {
      async generateText() {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const cap = governor.snapshot(key)?.cap ?? DEFAULT_CONCURRENCY;
        if (inFlight > cap) capAboveProviderObserved.push(inFlight);
        try {
          if (inFlight > PROVIDER_LIMIT) {
            rateLimited += 1;
            capAtFirst429 ??= cap;
            throw Object.assign(new Error("rate limited"), { isRetryable: true, statusCode: 429 });
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
          return {
            text: "ok",
            finishReason: "stop",
            usage: usage(1),
            totalUsage: usage(1),
          } as never;
        } finally {
          inFlight -= 1;
        }
      },
      streamText() {
        throw new Error("not used");
      },
    };
    const adapter = new AiSdkModelAdapter({
      retry: { baseDelayMs: 5, jitter: false, maxAttempts: 20, maxDelayMs: 5 },
      runtime,
    });
    const model = adapter.createModel({
      providerId: "prov",
      modelId: "alpha",
      providerConfig: testProviderConfig("prov"),
      modelConfig: testModelConfig(),
      options: { maxOutputTokens: 32_000, reasoningLevel: "disabled" },
    });

    const events: ModelNetworkStatusEvent[] = [];
    const requests: Promise<unknown>[] = [];
    for (let actor = 0; actor < ACTORS; actor += 1) {
      const activity = createActorModelActivity({
        port: governor,
        runId: "run-deep-research",
        handlers: { onWaiting: () => {}, onExecuting: () => {} },
      });
      // The admission port and state sink reach the runner through the call context (adapters/src/model/runner.ts spreads the whole context into the request).
      const statusSink: ModelStatusSink = { publish: (event) => void events.push(event) };
      const send = (querySource: string, toolCallId?: string) =>
        runWithModelInvocationContext(
          {
            metadata: { querySource, ...(toolCallId === undefined ? {} : { toolCallId }) },
            modelRequestAdmission: activity.admission as ModelRequestAdmission,
            statusSink,
          },
          () => model.generateText({ messages: [{ role: "user", content: "Ping" }] }),
        );
      requests.push(send("workflow_child"));
      for (let tool = 0; tool < TOOL_REQUESTS_PER_ACTOR; tool += 1) {
        requests.push(send("web_search_tool", `tc-${actor}-${tool}`));
      }
    }
    await Promise.all(requests);

    // The provider-observed in-flight never exceeds the governor cap at that moment (and so never exceeds the ceiling).
    expect(capAboveProviderObserved).toEqual([]);
    expect(maxInFlight).toBeLessThanOrEqual(DEFAULT_CONCURRENCY);
    // The first 429 lands on the ceiling, then cap drops below the ceiling at once - no more invisible traffic.
    expect(rateLimited).toBeGreaterThan(0);
    expect(capAtFirst429).toBe(DEFAULT_CONCURRENCY);
    const snapshot = governor.snapshot(key)!;
    expect(snapshot.cap).toBeLessThan(DEFAULT_CONCURRENCY);
    // 24 requests squeezing into 13 slots: at least someone queued, and every queued one got a ticket.
    const queued = events.filter((event) => event.type === "model_request_queued");
    const admitted = events.filter((event) => event.type === "model_request_admitted");
    expect(queued.length).toBeGreaterThan(0);
    expect(admitted.length).toBe(queued.length);
    // Tool-side requests did pass the gate: some of them queued too.
    expect(queued.some((event) => event.querySource === "web_search_tool")).toBe(true);
    expect(snapshot.inFlight).toBe(0);
  });
});

/**
 * The terminal-design regression scenario (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md): the Start Plan gateway returns
 * business code 3008 (`user concurrency limit exceeded`) at the user concurrency cap, and the classifier judges it `retryable:false` (the main-conversation
 * banner decision). Workflow traffic carries an unbounded budget, and the runner now reads the policy table: 3008 = retry - the request does not fail,
 * it feeds the governor as retry_scheduled{rate_limited}, cap converges below the ceiling, and all 24 requests complete.
 */
describe("workflow concurrency — Start Plan 3008 在 workflow 内是重试而不是失败", () => {
  it("6 子代理 × (1 turn + 3 工具请求)：无一失败、cap 收敛、每个 3008 都紧跟一条 retry_scheduled", async () => {
    const governor = createWorkflowConcurrencyGovernor({ defaultConcurrency: DEFAULT_CONCURRENCY });
    const key = workflowConcurrencyKey({ providerId: "prov", modelId: "alpha" } as never);

    let inFlight = 0;
    let concurrencyLimited = 0;
    const runtime: AiSdkModelRuntime = {
      async generateText() {
        inFlight += 1;
        try {
          if (inFlight > PROVIDER_LIMIT) {
            concurrencyLimited += 1;
            throw new ProviderBusinessError({
              providerCode: "3008",
              providerId: "prov",
              providerKind: "openai-compatible",
              providerMessage: "user concurrency limit exceeded",
              responseStatus: 429,
              statusCode: 429,
            });
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
          return {
            text: "ok",
            finishReason: "stop",
            usage: usage(1),
            totalUsage: usage(1),
          } as never;
        } finally {
          inFlight -= 1;
        }
      },
      streamText() {
        throw new Error("not used");
      },
    };
    const adapter = new AiSdkModelAdapter({
      // The bounded budget is deliberately tiny: if 3008 still took the classifier retryable:false, this would fail immediately.
      retry: { baseDelayMs: 5, jitter: false, maxAttempts: 2, maxDelayMs: 5 },
      runtime,
    });
    const model = adapter.createModel({
      providerId: "prov",
      modelId: "alpha",
      providerConfig: testProviderConfig("prov"),
      modelConfig: testModelConfig(),
      options: { maxOutputTokens: 32_000, reasoningLevel: "disabled" },
    });

    const events: ModelNetworkStatusEvent[] = [];
    const requests: Promise<unknown>[] = [];
    for (let actor = 0; actor < ACTORS; actor += 1) {
      const activity = createActorModelActivity({
        port: governor,
        runId: "run-start-plan",
        handlers: { onWaiting: () => {}, onExecuting: () => {} },
      });
      const statusSink: ModelStatusSink = { publish: (event) => void events.push(event) };
      const send = (querySource: string, toolCallId?: string) =>
        runWithModelInvocationContext(
          {
            metadata: { querySource, ...(toolCallId === undefined ? {} : { toolCallId }) },
            modelRequestAdmission: activity.admission as ModelRequestAdmission,
            // The budget travels via the call context (core runtime layer binds by taskType; here the workflow tier is given directly).
            modelRetryBudget: ModelRetryBudget.Unbounded,
            statusSink,
          },
          () => model.generateText({ messages: [{ role: "user", content: "Ping" }] }),
        );
      requests.push(send("workflow_child"));
      for (let tool = 0; tool < TOOL_REQUESTS_PER_ACTOR; tool += 1) {
        requests.push(send("web_search_tool", `tc-${actor}-${tool}`));
      }
    }
    const results = await Promise.allSettled(requests);

    // None failed: inside workflow, 3008 is a retry, not a termination.
    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    expect(concurrencyLimited).toBeGreaterThan(0);
    // The governor got the signal: cap converged below the ceiling.
    const snapshot = governor.snapshot(key)!;
    expect(snapshot.cap).toBeLessThan(DEFAULT_CONCURRENCY);
    expect(snapshot.inFlight).toBe(0);
    // Every 3008 is reported as a retryable failure + one retry_scheduled{rate_limited}; no terminal failed.
    const failed = events.filter((event) => event.type === "model_request_failed");
    expect(failed.length).toBe(concurrencyLimited);
    expect(failed.every((event) => event.retryable === true)).toBe(true);
    const scheduled = events.filter((event) => event.type === "model_retry_scheduled");
    expect(scheduled.length).toBe(concurrencyLimited);
    expect(scheduled.every((event) => event.reason === "rate_limited")).toBe(true);
  });
});

/**
 * The closed loop of main-agent retry honoring cooldown (docs/dynamic-workflow/concurrency.md "Where the port is bound"):
 * real governor observer + real adapter runner. The cooldown other requests left on the bucket: the main-agent first request ignores it, retries wait it out;
 * when the main agent alone hits the wall, the estimated cooldown it left does not lengthen its own next retry.
 */
describe("workflow concurrency — 主代理重试参考同桶冷却（真治理器 + 真 runner）", () => {
  const MODEL = { providerId: "prov", modelId: "alpha" };

  function mainAgentHarness(options: {
    failures: number;
    backoffMs: number;
    /** The Nth physical request (1-based) returns an empty completion with zero output. */
    emptyAt?: number[];
  }) {
    const governor = createWorkflowConcurrencyGovernor({ defaultConcurrency: DEFAULT_CONCURRENCY });
    const calls: number[] = [];
    const runtime: AiSdkModelRuntime = {
      async generateText() {
        calls.push(Date.now());
        if (options.emptyAt?.includes(calls.length)) {
          return { finishReason: "other", text: "", usage: usage(0) } as never;
        }
        if (calls.length <= options.failures) {
          throw Object.assign(new Error("rate limited"), { isRetryable: true, statusCode: 429 });
        }
        return { text: "ok", finishReason: "stop", usage: usage(1), totalUsage: usage(1) } as never;
      },
      streamText() {
        throw new Error("not used");
      },
    };
    const adapter = new AiSdkModelAdapter({
      retry: {
        backoffFactor: 1,
        baseDelayMs: options.backoffMs,
        jitter: false,
        maxAttempts: options.failures + 2,
        maxDelayMs: options.backoffMs,
      },
      runtime,
    });
    const model = adapter.createModel({
      ...MODEL,
      providerConfig: testProviderConfig(MODEL.providerId),
      modelConfig: testModelConfig(),
      options: { maxOutputTokens: 32_000, reasoningLevel: "disabled" },
    });
    const events: ModelNetworkStatusEvent[] = [];
    const sendAsMainAgent = () =>
      runWithModelInvocationContext(
        {
          metadata: { querySource: "main_turn" },
          modelRequestAdmission: governor.observer(),
          statusSink: { publish: (event) => void events.push(event) },
        },
        () => model.generateText({ messages: [{ role: "user", content: "Ping" }] }),
      );
    const retryDelays = () =>
      events.flatMap((event) => (event.type === "model_retry_scheduled" ? [event.delayMs] : []));
    return { governor, calls, events, sendAsMainAgent, retryDelays };
  }

  it("子 agent 的 1302 留下估计冷却：主代理首次请求立刻发出，重试等到冷却结束；子 agent 池的闸门照常开着", async () => {
    const { governor, calls, sendAsMainAgent, retryDelays } = mainAgentHarness({
      failures: 1,
      backoffMs: 5,
    });
    const key = workflowConcurrencyKey(MODEL as never);
    const subagents = governor.sessionSubagents("parent");
    // A sub-agent request hits 1302 without Retry-After; its own backoff is 400ms.
    const subagentTicket = await subagents.acquire({ model: MODEL });
    void subagentTicket.publish({
      type: "model_retry_scheduled",
      reason: "rate_limited",
      delayMs: 400,
      nextAttempt: 2,
      message: "1302",
    } as never);
    expect(governor.snapshot(key)?.cooldownUntil).toBeUndefined();

    const startedAt = Date.now();
    await sendAsMainAgent();

    // A first request ignores cooldown.
    expect(calls[0]! - startedAt).toBeLessThan(50);
    // The retry waits out the remaining cooldown (about 400ms), not the 5ms local backoff.
    const [delay] = retryDelays();
    expect(delay).toBeGreaterThan(300);
    expect(delay).toBeLessThanOrEqual(400);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(delay! - 10);
    // The estimated cooldown is only for the main agent: the controller holds no cooldown, and the sub-agent pool fast path hits as usual.
    expect(governor.snapshot(key)?.cooldownUntil).toBeUndefined();
    const again = subagents.tryAcquire!({ model: MODEL });
    expect(again).toBeDefined();
    again!.release();
  });

  it("主代理一个人撞墙：重试等待与本地退避逐次相同，自己的估计冷却不拉长自己", async () => {
    const backoffMs = 40;
    const { retryDelays, sendAsMainAgent } = mainAgentHarness({ failures: 3, backoffMs });
    await sendAsMainAgent();
    expect(retryDelays()).toEqual([backoffMs, backoffMs, backoffMs]);
  });

  it("空 completion 重试同样等到同桶冷却结束（第二次物理请求不早于冷却）", async () => {
    const { governor, calls, sendAsMainAgent, retryDelays } = mainAgentHarness({
      failures: 0,
      backoffMs: 5,
      emptyAt: [1],
    });
    const subagentTicket = await governor.sessionSubagents("parent").acquire({ model: MODEL });
    void subagentTicket.publish({
      type: "model_retry_scheduled",
      reason: "rate_limited",
      delayMs: 400,
      nextAttempt: 2,
      message: "1302",
    } as never);

    await sendAsMainAgent();

    expect(calls).toHaveLength(2);
    const [delay] = retryDelays();
    expect(delay).toBeGreaterThan(300);
    expect(delay).toBeLessThanOrEqual(400);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(delay! - 10);
  });

  it("空 completion 重试不改治理器信号：仍按 ended 结算，成功 streak 不被清掉，在飞归零", async () => {
    const { governor, sendAsMainAgent } = mainAgentHarness({
      failures: 0,
      backoffMs: 5,
      emptyAt: [2],
    });
    const key = workflowConcurrencyKey(MODEL as never);
    await sendAsMainAgent(); // The 1st physical request succeeds: streak 1
    await sendAsMainAgent(); // The 2nd empty completion (ended, streak unmoved) -> the 3rd succeeds: streak 2
    const snapshot = governor.snapshot(key)!;
    expect(snapshot.successStreak).toBe(2);
    expect(snapshot.cap).toBe(DEFAULT_CONCURRENCY);
    expect(snapshot.inFlight).toBe(0);
  });
});
