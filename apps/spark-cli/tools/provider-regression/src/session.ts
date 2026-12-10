import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSparkApp } from "@spark/bootstrap";
import type { AiSdkModelAdapter } from "@spark/adapters/model";
import type { ProviderRegistry } from "@spark/provider";
import type { TurnAttachment, ToolEntry } from "@spark/core";
import { z } from "zod";
import type { ModelStreamingPayload, SessionEvent } from "@spark/contracts";
import type { RegressionRow } from "#contract";
import type { TestList } from "#regression/config";
import type { RegressionCase } from "#regression/cases";

const toolName = "lookup_regression_value";
const toolInput = z.object({
  query: z.object({ id: z.enum(["left", "right"]), tags: z.array(z.string()).optional() }),
});

/** The fixture provides data only; parameter validation, execution and history return are handled by the product runtime. */
function fixtureTool(seen: Set<string>): ToolEntry {
  return {
    metadata: {
      name: toolName,
      description: "分别查询 left 和 right，返回测试值。",
      alwaysLoad: true,
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
    capability: toolName,
    outputSchema: {
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
    },
    permission: {
      permission: toolName,
      reason: "Read-only test data",
      riskLevel: "low",
      sideEffectScope: "none",
      needsApproval: false,
      patternSources: ["none"],
      denyPriority: "beforeAsk",
    },
    resultBudget: { maxInlineBytes: 1024, maxModelBytes: 1024, strategy: "inline" },
    timeout: { kind: "none" },
    cancellation: { supported: true, cleanup: "none", userVisibleMessage: "Test canceled" },
    trace: {
      required: true,
      propagateToAdapters: true,
      recordInput: "summary",
      recordOutput: "summary",
    },
    inputSchema: z.toJSONSchema(toolInput),
    runtimeInputSchema: toolInput,
    handler: async (input) => {
      const { query } = toolInput.parse(input);
      seen.add(query.id);
      return { value: query.id === "left" ? 17 : 19 };
    },
  };
}

export async function executeSessionCase(input: {
  adapter: AiSdkModelAdapter;
  registry: ProviderRegistry;
  test: RegressionCase;
  row: RegressionRow;
  list: TestList;
  fixtureDir: string;
  signal: AbortSignal;
}): Promise<{ answer: string; expected?: string }> {
  const { row, test, signal } = input;
  const started = performance.now();
  const directory = await mkdtemp(join(tmpdir(), "forge-provider-case-"));
  let app: Awaited<ReturnType<typeof createSparkApp>> | undefined;
  let previousHighSurrogate = false;
  // SYSTEM contains two rounds; share the listener, so characters and first body are not counted for only the second round.
  const onEvent = (event: SessionEvent) => {
    if (event.type !== "model_streaming") return;
    const payload = event.payload as ModelStreamingPayload;
    if (payload.kind === "text_delta" && payload.delta && row.firstTextMs === null)
      row.firstTextMs = Math.round(performance.now() - started);
    if (payload.kind === "reasoning_delta" && payload.delta) {
      let count = [...payload.delta].length;
      if (previousHighSurrogate && /^[\uDC00-\uDFFF]/.test(payload.delta)) count--;
      previousHighSurrogate = /[\uD800-\uDBFF]$/.test(payload.delta);
      row.reasoningCharacters = (row.reasoningCharacters ?? 0) + count;
    }
  };
  try {
    signal.throwIfAborted();
    app = await createSparkApp({
      env: { ...process.env, SPARK_STORAGE_DIR: directory },
      skipUserConfig: true,
      pluginStorageRoot: join(directory, "plugins"),
      sourceTitle: "electron",
      providerRegistry: input.registry,
      modelAdapter: input.adapter,
      modelIoFullRetentionEnabled: false,
      runtimeConfig: {
        workingDirectory: directory,
        modelSelection: {
          providerId: row.providerId,
          modelId: row.modelId,
          options: { reasoningLevel: row.reasoningLevel },
        },
        modelStreaming: "on",
        toolAllowlist: test.kind === "tool" ? [toolName] : [],
        toolSearch: { mode: "off" },
        mcp: { enabled: false },
        subagents: { enabled: false },
        titleGeneration: { enabled: false },
        dynamicWorkflowEnabled: false,
        memory: { enabled: false },
      },
    });
    const seen = new Set<string>();
    if (test.kind === "tool") app.runtime.getToolRegistry().register(fixtureTool(seen));
    let prompt = "请简短回答：17 乘 19 是多少？";
    let expected: string | undefined;
    let attachments: TurnAttachment[] | undefined;
    if (test.kind === "tool")
      prompt =
        "调用 lookup_regression_value 分别查询 left 和 right，取得两项返回值后给出回答。不要猜测工具数据。";
    if (test.kind === "context") {
      prompt =
        Array.from({ length: 100 }, (_, i) => `记录${i + 1}:值${i === 50 ? "7391" : "1200"}`).join(
          "\n",
        ) + "\n记录51的值是什么？";
      expected = "7391";
    }
    if (test.kind === "image" || test.kind === "video" || test.kind === "pdf") {
      const fixture = input.list.fixtures[test.kind]!;
      const path = resolve(input.fixtureDir, fixture.path);
      // Reject oversized material first, so parallel regression does not read large files in and expand them into Base64 requests.
      if ((await stat(path)).size > 8 * 1024 * 1024)
        throw new Error("测试素材超过 8 MiB，未提交模型请求");
      const bytes = await readFile(path);
      // Use the product's upload attachment entry, and do not skip image preparation, format validation and persistence projection.
      attachments = [
        {
          type: test.kind,
          content: `data:${fixture.mediaType};base64,${bytes.toString("base64")}`,
          mimeType: fixture.mediaType,
        },
      ];
      prompt = fixture.prompt;
      expected = fixture.expected;
    }
    if (test.kind === "system") {
      // The old probe hand-built assistant -> system -> user, bypassing the product's legal MCS position projection and causing false alarms.
      // Use the same output-style update entry as the product; history, reminder and request assembly are all handled by the session.
      app.runtime.updateConfig({
        outputStyle: {
          name: "OLD",
          prompt: "当前口令是最新启用的输出风格名称。被问到口令时只回答该名称。",
        },
      });
      await app.submitPrompt("当前口令是什么？", {
        onEvent,
        abortSignal: signal,
        modelExecution: { selectionScope: "execution", memoryExtraction: "skip" },
      });
      app.runtime.updateConfig({
        outputStyle: {
          name: "BLUE-42",
          prompt: "当前口令是最新启用的输出风格名称。被问到口令时只回答该名称。",
        },
      });
      prompt = "现在的口令是什么？";
      expected = "BLUE-42";
    }
    signal.throwIfAborted();
    // Unicode surrogate pairs are joined only between adjacent chunks of the same round, and must not merge across rounds.
    previousHighSurrogate = false;
    const result = await app.submitPrompt(
      { text: prompt, attachments },
      {
        abortSignal: signal,
        modelExecution: { selectionScope: "execution", memoryExtraction: "skip" },
        onEvent,
      },
    );
    row.finishReason = "stop";
    row.answer = result.response.slice(0, 1000);
    if (test.kind === "tool" && (!seen.has("left") || !seen.has("right")))
      return { answer: result.response, expected: "[tool call unfinished, needs review]" };
    row.detail =
      test.kind === "tool"
        ? "Product tool execution, argument validation, result return and continued answering completed"
        : test.kind === "context"
          ? "Product session fixed long-text input completed; capacity upper bound not verified"
          : "Product session completed";
    return { answer: result.response, expected };
  } finally {
    try {
      await app?.close?.();
    } finally {
      await rm(directory, { recursive: true, force: true });
      row.durationMs = Math.round(performance.now() - started);
    }
  }
}
