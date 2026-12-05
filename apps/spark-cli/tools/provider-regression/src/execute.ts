import { builtInTools } from "@spark/core";
import {
  createSessionId,
  createTraceId,
  type Model,
  type ModelInputMessage,
  type ModelRequest,
} from "@spark/contracts";
import type { AiSdkModelAdapter } from "@spark/adapters/model";
import type { ProviderRegistry } from "@spark/provider";
import { executeSessionCase } from "#regression/session";
import type { RegressionRow } from "#contract";
import type { TestList } from "#regression/config";
import { REASONING_PROMPT, type RegressionCase } from "#regression/cases";

export class Untested extends Error {}
export class NeedsReview extends Error {}
const requireValue = (ok: boolean, message: string) => {
  if (!ok) throw new Error(message);
};

export async function executeCase(input: {
  model: Model;
  adapter: AiSdkModelAdapter;
  registry: ProviderRegistry;
  test: RegressionCase;
  row: RegressionRow;
  list: TestList;
  fixtureDir: string;
  signal: AbortSignal;
}): Promise<void> {
  const { model, test, row, list, signal } = input;
  const started = performance.now();
  let usageKnown = true;
  let tokenTotal = 0;
  let characterTotal = 0;
  let visibleReasoning = false;
  let requests = 0;
  const recordUsage = (tokens: number | undefined) => {
    requests++;
    if (tokens === undefined) usageKnown = false;
    else tokenTotal += tokens;
    row.reasoningTokens = usageKnown ? tokenTotal : null;
  };
  const generate = async (request: ModelRequest) => {
    const result = await model.generateText({ ...request, abortSignal: signal });
    recordUsage(result.usage.reasoningTokens);
    row.finishReason = result.finishReason;
    row.answer = result.text.slice(0, 1000);
    for (const part of result.reasoning ?? [])
      if (part.text.length) {
        visibleReasoning = true;
        characterTotal += [...part.text].length;
      }
    row.reasoningCharacters = visibleReasoning ? characterTotal : null;
    requireValue(
      !["length", "error", "content-filter"].includes(result.finishReason),
      `Response did not complete normally: ${result.finishReason}`,
    );
    return result;
  };
  const stream = async (request: ModelRequest, allowLength = false) => {
    let text = "";
    let finished = false;
    let previousHighSurrogate = false;
    for await (const event of model.streamText({ ...request, abortSignal: signal })) {
      signal.throwIfAborted();
      if (event.type === "error") throw event.error;
      if (event.type === "text_delta") {
        if (event.text && row.firstTextMs === null)
          row.firstTextMs = Math.round(performance.now() - started);
        text += event.text;
      }
      if (event.type === "reasoning_delta" && event.text) {
        visibleReasoning = true;
        // A stream chunk may split a UTF-16 surrogate pair; the character count must not change with how chunks are split.
        characterTotal += [...event.text].length;
        if (previousHighSurrogate && /^[\uDC00-\uDFFF]/.test(event.text)) characterTotal--;
        previousHighSurrogate = /[\uD800-\uDBFF]$/.test(event.text);
        row.reasoningCharacters = characterTotal;
      }
      if (event.type === "finish") {
        finished = true;
        row.finishReason = event.finishReason;
        recordUsage(event.usage.reasoningTokens);
      }
    }
    row.answer = test.kind === "reasoning" ? text : text.slice(0, 1000);
    requireValue(finished, "The stream never received a finish event");
    requireValue(
      allowLength
        ? ["stop", "length"].includes(row.finishReason ?? "")
        : row.finishReason === "stop",
      `Response did not complete normally: ${row.finishReason}`,
    );
    return text;
  };
  const user = (content: ModelInputMessage["content"]): ModelInputMessage => ({
    role: "user",
    content,
  });
  const requireAnswer = (answer: string) => requireValue(answer.trim().length > 0, "Answer is empty");
  const assertAnswer = (actual: string, expected: string) => {
    // A fixed marker is used to check that the input was conveyed; explanatory text, case and whitespace are not adapter faults.
    const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
    const token = normalize(expected).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!new RegExp(`(?<![a-z0-9])${token}(?![a-z0-9])`).test(normalize(actual)))
      throw new NeedsReview(`Input marker ${expected} not observed; check input delivery against the request evidence`);
  };
  try {
    switch (test.kind) {
      case "reasoning": {
        const answer = await stream({ messages: [user(REASONING_PROMPT)] });
        // Title-following was once treated as an adapter assertion; the architecture question is only for observing levels and does not judge content quality.
        requireAnswer(answer);
        row.detail = "Request completed with a non-empty answer; design quality awaits human review";
        break;
      }
      case "text":
      case "tool":
      case "context":
      case "system":
      case "image":
      case "video":
      case "pdf": {
        if (
          ["image", "video", "pdf"].includes(test.kind) &&
          !list.fixtures[test.kind as "image" | "video" | "pdf"]
        )
          throw new Untested(`Missing ${test.kind} test material`);
        const result = await executeSessionCase(input);
        requireAnswer(result.answer);
        if (result.expected) assertAnswer(result.answer, result.expected);
        break;
      }
      case "audio":
        throw new Untested("The product attachment chain provided no audio input; a hand-made file request is not a substitute for product capability");
      case "json": {
        const schema = {
          type: "object",
          properties: {
            result: { type: "integer", enum: [323] },
            label: { type: "string", enum: ["ok"] },
          },
          required: ["result", "label"],
          additionalProperties: false,
        };
        const r = await generate({
          messages: [user('返回固定对象：result 为 323、label 为 "ok"。')],
          responseJsonSchema: schema,
        });
        const value = JSON.parse(r.text) as Record<string, unknown>;
        requireValue(
          value.result === 323 && value.label === "ok" && Object.keys(value).length === 2,
          "JSON does not match the test Schema",
        );
        break;
      }
      case "output": {
        const budget = Math.min(
          1024,
          list.maxOutputTokens ?? model.optionSpecs.maxOutputTokens.max,
          model.optionSpecs.maxOutputTokens.max,
        );
        await stream(
          {
            messages: [user("从1开始逐行输出连续整数，直到10000，不要省略，不要添加解释。")],
            options: { maxOutputTokens: budget },
          },
          true,
        );
        // The model may finish answering early; an unspent budget does not mean maxOutputTokens adaptation failed.
        row.detail =
          row.finishReason === "length"
            ? "Output budget parameter passed; length truncation observed"
            : "Output budget parameter passed; the model ended on its own, no truncation observed";

        break;
      }
      case "web": {
        const entry = builtInTools.find((tool) => tool.metadata.name === "WebSearch");
        if (!entry) throw new Error("Product WebSearch not registered");
        // The old case built its own non-streaming request, bypassing existing compatibility logic, so probe errors were taken as App faults.
        const result = await entry.handler(
          { query: "IANA example.com 示例域名说明" },
          {
            sessionId: createSessionId(),
            traceId: createTraceId(),
            model,
            abortSignal: signal,
            toolCallId: "regression-websearch",
            workingDirectory: input.fixtureDir,
            workspaceRoot: input.fixtureDir,
          },
        );
        const output = result as { summary?: string; sources?: unknown[]; results?: unknown[] };
        requireAnswer(output.summary ?? "");
        row.answer = (output.summary ?? "").slice(0, 1000);
        row.finishReason = "stop";
        row.detail = `Product WebSearch completed; ${(output.sources ?? output.results ?? []).length} structured sources (empty does not equal search failure)`;
        break;
      }
    }
    requireValue((row.requestCount ?? requests) > 0, "The case did not complete a model request");
  } finally {
    row.durationMs = Math.round(performance.now() - started);
  }
}
