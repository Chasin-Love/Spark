import { readFile } from "node:fs/promises";
import type { E2ENetworkCaptureArtifact } from "./network-capture-proxy.js";

export interface UpstreamRequestQuery {
  includeTitle?: boolean;
  excludes?: string[];
  includes?: string[];
  lastUserMessageExcludes?: string[];
  lastUserMessageIncludes?: string[];
}

export interface UpstreamRequestIndexOptions {
  afterIndex?: number;
  beforeIndex?: number;
}

export interface UpstreamToolResultSnapshot {
  content: string;
  isError: boolean;
  toolCallId: string;
}

export interface UpstreamRequestEvidence {
  fixtureId: string | null;
  requestHost: string | null;
  path: string;
  requestJson: unknown;
  responseBodyBytes: number;
  responseEventCount: number;
  responseTextPreview: string | null;
  startedAt: string;
  status: E2ENetworkCaptureArtifact["records"][number]["status"];
  statusCode: number | null;
}

export async function countUpstreamRequestsContaining(text: string) {
  return countUpstreamRequests({ includes: [text] });
}

export async function countUpstreamRequestsContainingAll(texts: string[]) {
  return countUpstreamRequests({ includes: texts });
}

export async function countUpstreamTitleRequestsContaining(text: string) {
  const artifact = await readUpstreamCaptureArtifact();
  return (
    artifact?.records.filter(
      (record) =>
        record.method === "POST" &&
        isUpstreamModelRequestPath(record.path) &&
        captureContainsText(record.requestJson, "Generate a concise title") &&
        captureContainsText(record.requestJson, text),
    ).length ?? 0
  );
}

export async function countUpstreamRequests(
  query: UpstreamRequestQuery,
  options: UpstreamRequestIndexOptions = {},
) {
  const artifact = await readUpstreamCaptureArtifact();
  return (
    artifact?.records.filter(
      (record, recordIndex) =>
        isWithinIndexOptions(recordIndex, options) && matchesUpstreamRequest(record, query),
    ).length ?? 0
  );
}

export async function getUpstreamRequestRecordCount() {
  const artifact = await readUpstreamCaptureArtifact();
  return artifact?.records.length ?? 0;
}

/**
 * Return already-redacted replay request evidence, for fault-stream E2E to cross-check the fixture, the request history and
 * the capture state. Looking only at the UI completion copy would let even a fixture-missing 500 retry be misjudged.
 */
export async function getUpstreamRequestEvidence(
  query: UpstreamRequestQuery,
  options: UpstreamRequestIndexOptions = {},
): Promise<UpstreamRequestEvidence[]> {
  const artifact = await readUpstreamCaptureArtifact();
  return (artifact?.records ?? [])
    .filter(
      (record, recordIndex) =>
        isWithinIndexOptions(recordIndex, options) && matchesUpstreamRequest(record, query),
    )
    .map((record) => ({
      fixtureId: record.replay?.fixtureId ?? null,
      requestHost: record.requestHeaders.host ?? null,
      path: record.path,
      requestJson: record.requestJson,
      responseBodyBytes: record.responseBodyBytes,
      responseEventCount: record.responseEvents?.length ?? 0,
      responseTextPreview: record.responseTextPreview ?? null,
      startedAt: record.startedAt,
      status: record.status,
      statusCode: record.statusCode ?? null,
    }));
}

export async function getLatestUpstreamToolResultByToolCallId(
  toolCallId: string,
): Promise<UpstreamToolResultSnapshot | null> {
  const artifact = await readUpstreamCaptureArtifact();
  const records = artifact?.records ?? [];
  for (let recordIndex = records.length - 1; recordIndex >= 0; recordIndex -= 1) {
    const result = readUpstreamToolResultFromRequest(records[recordIndex]?.requestJson, toolCallId);
    if (result) return result;
  }
  return null;
}

/** Return the tool names actually exposed in the first matching provider request, for checking the turn-scoped tool permission boundary. */
export async function getUpstreamRequestToolNames(query: UpstreamRequestQuery): Promise<string[]> {
  const record = await findUpstreamRequestRecord(query);
  return readUpstreamRequestTools(record?.requestJson).map(readUpstreamToolName).filter(Boolean);
}

/** Return the raw tool contract in the first matching provider request, covering description and input schema. */
export async function getUpstreamRequestToolContract(
  query: UpstreamRequestQuery,
  toolName: string,
): Promise<unknown | null> {
  const record = await findUpstreamRequestRecord(query);
  return (
    readUpstreamRequestTools(record?.requestJson).find(
      (tool) => readUpstreamToolName(tool) === toolName,
    ) ?? null
  );
}

export async function findFirstUpstreamRequestIndex(
  query: UpstreamRequestQuery,
  options: UpstreamRequestIndexOptions = {},
) {
  const artifact = await readUpstreamCaptureArtifact();
  const records = artifact?.records ?? [];
  const index = records.findIndex(
    (record, recordIndex) =>
      isWithinIndexOptions(recordIndex, options) && matchesUpstreamRequest(record, query),
  );
  return index >= 0 ? index : null;
}

export async function findLastUpstreamRequestIndex(
  query: UpstreamRequestQuery,
  options: UpstreamRequestIndexOptions = {},
) {
  const artifact = await readUpstreamCaptureArtifact();
  const records = artifact?.records ?? [];
  for (let index = records.length - 1; index >= 0; index--) {
    if (isWithinIndexOptions(index, options) && matchesUpstreamRequest(records[index]!, query)) {
      return index;
    }
  }
  return null;
}

export async function waitForUpstreamRequestContaining(text: string, timeout = 30000) {
  await waitForUpstreamRequest({ includes: [text] }, `没有捕获到 上游 请求 body: ${text}`, timeout);
}

export async function waitForUpstreamRequest(
  query: UpstreamRequestQuery,
  timeoutMsg: string,
  timeout = 30000,
  options: UpstreamRequestIndexOptions = {},
) {
  let latestCount = 0;
  try {
    await browser.waitUntil(
      async () => {
        latestCount = await countUpstreamRequests(query, options);
        return latestCount > 0;
      },
      {
        timeout,
        timeoutMsg,
      },
    );
  } catch (error) {
    const artifact = await readUpstreamCaptureArtifact();
    // Bug root cause: the old timeoutMsg interpolated latestCount to 0 before waitUntil started,
    // so after a shard failure "request not sent" and "request sent but body mismatched" were indistinguishable. On timeout the scene
    // The final artifact must be re-read, and only the redacted fixture/status/missing-condition summary may be output.
    throw new Error(
      `${timeoutMsg}; latestCount=${latestCount}; capture=${JSON.stringify(
        summarizeUpstreamCapture(artifact, query, options),
      )}`,
      { cause: error },
    );
  }
}

export async function expectNoUpstreamRequestForTextWithin(text: string, durationMs: number) {
  const before = await countUpstreamRequestsContaining(text);
  await browser.pause(durationMs);
  const after = await countUpstreamRequestsContaining(text);
  expect(after).toBe(before);
}

async function readUpstreamCaptureArtifact(): Promise<E2ENetworkCaptureArtifact | null> {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
  if (!capturePath) {
    return null;
  }
  try {
    return JSON.parse(await readFile(capturePath, "utf-8")) as E2ENetworkCaptureArtifact;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function captureContainsText(value: unknown, expected: string): boolean {
  if (typeof value === "string") {
    return value.includes(expected);
  }
  if (Array.isArray(value)) {
    return value.some((item) => captureContainsText(item, expected));
  }
  if (!value || typeof value !== "object") {
    return false;
  }
  return Object.values(value).some((child) => captureContainsText(child, expected));
}

function matchesUpstreamRequest(
  record: E2ENetworkCaptureArtifact["records"][number],
  query: UpstreamRequestQuery,
) {
  const latestUserMessageText =
    query.lastUserMessageIncludes || query.lastUserMessageExcludes
      ? readLatestUserMessageText(record.requestJson)
      : "";
  return (
    record.method === "POST" &&
    isUpstreamModelRequestPath(record.path) &&
    (query.includeTitle || !captureContainsText(record.requestJson, "Generate a concise title")) &&
    (query.includes ?? []).every((text) => captureContainsText(record.requestJson, text)) &&
    !(query.excludes ?? []).some((text) => captureContainsText(record.requestJson, text)) &&
    (query.lastUserMessageIncludes ?? []).every((text) => latestUserMessageText.includes(text)) &&
    !(query.lastUserMessageExcludes ?? []).some((text) => latestUserMessageText.includes(text))
  );
}

function isUpstreamModelRequestPath(path: string): boolean {
  return (
    path.includes("/messages") || path.includes("/chat/completions") || path.includes("/responses")
  );
}

async function findUpstreamRequestRecord(query: UpstreamRequestQuery) {
  const artifact = await readUpstreamCaptureArtifact();
  return artifact?.records.find((record) => matchesUpstreamRequest(record, query)) ?? null;
}

function readUpstreamRequestTools(requestJson: unknown): unknown[] {
  if (!requestJson || typeof requestJson !== "object") return [];
  const tools = (requestJson as { tools?: unknown }).tools;
  return Array.isArray(tools) ? tools : [];
}

function readUpstreamToolName(tool: unknown): string {
  if (!tool || typeof tool !== "object") return "";
  const directName = (tool as { name?: unknown }).name;
  if (typeof directName === "string") return directName;
  const nestedFunction = (tool as { function?: unknown }).function;
  if (!nestedFunction || typeof nestedFunction !== "object") return "";
  const nestedName = (nestedFunction as { name?: unknown }).name;
  return typeof nestedName === "string" ? nestedName : "";
}

function readLatestUserMessageText(requestJson: unknown): string {
  if (!requestJson || typeof requestJson !== "object") {
    return "";
  }
  const messages = (requestJson as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) {
    return "";
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || typeof message !== "object") {
      continue;
    }
    if ((message as { role?: unknown }).role !== "user") {
      continue;
    }
    return readMessageContentText((message as { content?: unknown }).content);
  }
  return "";
}

export function readUpstreamToolResultFromRequest(
  requestJson: unknown,
  toolCallId: string,
): UpstreamToolResultSnapshot | null {
  if (!requestJson || typeof requestJson !== "object") return null;
  const messages = (requestJson as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return null;
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const message = messages[messageIndex];
    if (!message || typeof message !== "object") continue;
    const openAiMessage = message as {
      role?: unknown;
      tool_call_id?: unknown;
      content?: unknown;
      is_error?: unknown;
    };
    if (openAiMessage.role === "tool" && openAiMessage.tool_call_id === toolCallId) {
      // Chat Completions uses standalone tool messages, not Anthropic's content[].tool_result.
      // Standard OpenAI has no error boolean field; the caller must also check the expected output and cannot judge success by isError=false alone.
      return {
        content: readMessageContentText(openAiMessage.content),
        isError: openAiMessage.is_error === true,
        toolCallId,
      };
    }
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (let partIndex = content.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = content[partIndex];
      if (!part || typeof part !== "object") continue;
      const record = part as {
        content?: unknown;
        is_error?: unknown;
        tool_use_id?: unknown;
        type?: unknown;
      };
      if (record.type !== "tool_result" || record.tool_use_id !== toolCallId) {
        continue;
      }
      return {
        content: readMessageContentText(record.content),
        isError: record.is_error === true,
        toolCallId,
      };
    }
  }
  return null;
}

function readMessageContentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part) => {
      if (!part || typeof part !== "object") {
        return "";
      }
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string") return text;
      // Keep the same semantics as the replay matcher: the latest user message contains tool_result,
      // and it must not degrade into a whole-body search that mistakenly hits the marker inside assistant tool code.
      if ((part as { type?: unknown }).type === "tool_result") {
        return readMessageContentText((part as { content?: unknown }).content);
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function isWithinIndexOptions(index: number, options: UpstreamRequestIndexOptions) {
  if (options.afterIndex !== undefined && index <= options.afterIndex) return false;
  if (options.beforeIndex !== undefined && index >= options.beforeIndex) return false;
  return true;
}

function summarizeUpstreamCapture(
  artifact: E2ENetworkCaptureArtifact | null,
  query: UpstreamRequestQuery,
  options: UpstreamRequestIndexOptions,
) {
  const records = artifact?.records ?? [];
  return {
    configured: Boolean(process.env.E2E_PROVIDER_CAPTURE_PATH?.trim()),
    recordCount: records.length,
    records: records.slice(-12).map((record, offset) => {
      const index = Math.max(0, records.length - 12) + offset;
      const latestUserMessageText = readLatestUserMessageText(record.requestJson);
      return {
        fixtureId: record.replay?.fixtureId ?? null,
        index,
        matches: isWithinIndexOptions(index, options) && matchesUpstreamRequest(record, query),
        missingIncludes: (query.includes ?? []).filter(
          (text) => !captureContainsText(record.requestJson, text),
        ),
        missingLastUserMessageIncludes: (query.lastUserMessageIncludes ?? []).filter(
          (text) => !latestUserMessageText.includes(text),
        ),
        status: record.status,
        statusCode: record.statusCode ?? null,
      };
    }),
  };
}
