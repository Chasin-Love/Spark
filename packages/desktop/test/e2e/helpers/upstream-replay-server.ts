/* eslint-disable max-lines -- the Upstream E2E replay server keeps fixture matching, capture artifacts, chunk timeline and SSE timeline replay together; splitting them would make the record/replay protocol harder to trace. */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import type {
  E2ENetworkCaptureArtifact,
  E2ENetworkCaptureRecord,
  E2ENetworkCaptureResponseEvent,
  E2ENetworkResponseChunk,
} from "./network-capture-proxy.js";
import { isE2EFileReplaceConflict, writeE2EJsonFileAtomically } from "./e2e-atomic-json-file.js";
import {
  redactE2ENetworkCaptureJson,
  redactE2ENetworkCaptureJsonText,
  sanitizeE2ENetworkCaptureHeaders,
} from "./e2e-network-capture-redaction.js";
import { resolveUpstreamModels } from "./upstream-recorded-models.js";

// When the fixture names no model, the replay response uses the same model as the E2E provider (env var or recorded model).
const DEFAULT_REPLAY_MODEL = resolveUpstreamModels().model;
const LATEST_AGENT_ID_REPLAY_TOKEN = "{{latestAgentId}}";
const LATEST_BASH_TASK_ID_REPLAY_TOKEN = "{{latestBashTaskId}}";
const MEMORY_ROOT_REPLAY_TOKEN = "{{memoryRoot}}";
const LATEST_AUTOMATION_ID_REPLAY_TOKEN = "{{latestAutomationId}}";
const LATEST_WORKFLOW_RUN_ID_REPLAY_TOKEN = "{{latestWorkflowRunId}}";
const LATEST_WORKFLOW_QUESTION_ID_REPLAY_TOKEN = "{{latestWorkflowQuestionId}}";
const BROWSER_FIXTURE_URL_REPLAY_TOKEN = "{{browserFixtureUrl}}";
const LATEST_BROWSER_TAB_ID_REPLAY_TOKEN = "{{latestBrowserTabId}}";
const LATEST_BROWSER_TAB_A_ID_REPLAY_TOKEN = "{{latestBrowserTabAId}}";
const LATEST_BROWSER_TAB_B_ID_REPLAY_TOKEN = "{{latestBrowserTabBId}}";
const ARTIFACT_RETRY_MIN_DELAY_MS = 50;
const ARTIFACT_RETRY_MAX_DELAY_MS = 1000;

export interface UpstreamReplayServer {
  artifactPath: string;
  baseUrl: string;
  host: string;
  port: number;
  stop(): Promise<void>;
}

interface StartUpstreamReplayServerOptions {
  artifactPath: string;
  artifactWriter?: typeof writeE2EJsonFileAtomically;
  fixtureVariables?: Readonly<Record<string, string>>;
  fixturePaths: string[];
  host?: string;
  port?: number;
}

interface UpstreamReplayFixtureFile {
  fixtures: UpstreamReplayFixture[];
  version: 1;
}

type UpstreamReplayCloseMode = "end" | "destroy";

export interface UpstreamReplayFixture {
  metadata?: { timingPolicy?: string };
  captured?: {
    capturedAt?: string;
    model?: string;
    requestBodyBytes?: number;
    responseBodyBytes?: number;
    statusCode?: number;
    url?: string;
  };
  description?: string;
  id: string;
  maxMatches?: number;
  match: {
    bodyExcludes?: string[];
    bodyIncludes?: string[];
    lastUserMessageExcludes?: string[];
    lastUserMessageIncludes?: string[];
    method?: string;
    pathIncludes?: string;
  };
  replay?: {
    consumeOnce?: boolean;
  };
  response: {
    body?: string;
    chunks?: UpstreamReplayResponseChunk[];
    closeMode?: UpstreamReplayCloseMode;
    delayMs?: number;
    /** controlled-stream only: every boundary waits for the test to finish the matching operation before releasing. */
    releaseAfterChunks?: number | number[];
    events?: E2ENetworkCaptureResponseEvent[];
    headers?: Record<string, string>;
    statusCode: number;
    statusMessage?: string;
    text?: UpstreamReplayTextResponse | string;
    toolUse?: UpstreamReplayToolUseResponse;
    toolUses?: UpstreamReplayToolUseResponse[];
  };
}

interface ReplayVariables {
  browserFixtureUrl?: string;
  latestBrowserTabAId?: string;
  latestBrowserTabBId?: string;
  latestBrowserTabId?: string;
  latestAgentId?: string;
  latestBashTaskId?: string;
  memoryRoot?: string;
  latestAutomationId?: string;
  latestWorkflowRunId?: string;
  appControlTargetRef?: Record<string, unknown>;
  appControlResults?: Record<string, unknown>;
  latestWorkflowQuestionId?: string;
}

interface UpstreamReplayResponseChunk {
  base64?: string;
  byteLength?: number;
  offsetMs: number;
  text?: string;
}

interface UpstreamReplayTextResponse {
  id?: string;
  inputTokens?: number;
  model?: string;
  outputTokens?: number;
  text: string;
}

interface UpstreamReplayToolUseResponse {
  id?: string;
  input: Record<string, unknown>;
  inputTokens?: number;
  messageId?: string;
  model?: string;
  name: string;
  outputTokens?: number;
}

type MutableCaptureRecord = E2ENetworkCaptureRecord;

export async function startUpstreamReplayServer(
  options: StartUpstreamReplayServerOptions,
): Promise<UpstreamReplayServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const artifactPath = resolve(options.artifactPath);
  const artifactWriter = options.artifactWriter ?? writeE2EJsonFileAtomically;
  // Bug root cause: absolute paths in provider fixtures used to be hardcoded as POSIX temp dirs,
  // so Windows Node and Git Bash would touch different files. Static variables must be expanded before the matcher,
  // otherwise the response gets the right path but the request still misses because the matcher contains the token.
  const fixtures = options.fixturePaths.flatMap((path) =>
    loadFixtureFile(path, options.fixtureVariables),
  );
  for (const fixture of fixtures) {
    const boundary = fixture.response.releaseAfterChunks;
    if (boundary === undefined) continue;
    const counts = Array.isArray(boundary) ? boundary : [boundary];
    if (
      fixture.metadata?.timingPolicy !== "controlled-stream" ||
      counts.length === 0 ||
      counts.some(
        (count, index) =>
          !Number.isInteger(count) ||
          count < 1 ||
          count >= (fixture.response.chunks?.length ?? 0) ||
          (index > 0 && count <= counts[index - 1]!),
      ) ||
      fixture.response.events?.length
    ) {
      throw new Error(`无效受控流 fixture: ${fixture.id}；不得改变 recorded/fault stream 的时间轴`);
    }
  }
  const fixtureMatchCounts = new Map<string, number>();
  const records: MutableCaptureRecord[] = [];
  const gates = new Map<string, { release(): void; cancel(): void }>();

  const holdStream = (id: string, response: ServerResponse) =>
    new Promise<void>((resolveGate, rejectGate) => {
      if (gates.has(id)) {
        rejectGate(new Error(`重复的受控请求: ${id}`));
        return;
      }
      const finish = (error?: Error) => {
        clearTimeout(timer);
        response.off("close", closed);
        gates.delete(id);
        if (error) rejectGate(error);
        else resolveGate();
      };
      const closed = () => finish(new Error(`受控流已断开: ${id}`));
      const timer = setTimeout(() => finish(new Error(`受控流未被测试释放: ${id}`)), 120_000);
      gates.set(id, { release: () => finish(), cancel: closed });
      response.once("close", closed);
    });

  let serverPort = requestedPort;
  let baseUrl = `http://${host}:${serverPort}`;

  // Bug cause (CR-01): capture is a full snapshot of records, and the test side polls the file directly without triggering a write.
  // The old implementation snapshotted at enqueue time; the in-request write hit a Windows occupancy conflict (a reader reading the whole 60MB
  // capture kept rename failing with EPERM), which was only warned and dropped, so with no new request after the conflict cleared nothing was written again,
  // and waitForUpstreamRequest kept reading the old snapshot until timeout.
  // Fix: the single source of truth is the in-memory records; a change only marks artifactDirty, and the single serial write loop
  // generates the newest snapshot at write time (multiple changes merge, and an old snapshot never overwrites a newer one). Occupancy conflicts keep dirty and retry with backoff,
  // so the catch-up write does not depend on the next model request or stop().
  let artifactDirty = false;
  let artifactWriteLoop: Promise<void> | undefined;
  let artifactRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let artifactRetryDelayMs = ARTIFACT_RETRY_MIN_DELAY_MS;
  let artifactWritesClosed = false;

  const buildArtifact = (): E2ENetworkCaptureArtifact => ({
    generatedAt: new Date().toISOString(),
    proxy: {
      caCertPath: "",
      host,
      port: serverPort,
      proxyUrl: baseUrl,
    },
    records: records.map(serializeRecord),
    version: 1,
  });

  const runArtifactWrites = async () => {
    while (artifactDirty) {
      artifactDirty = false;
      try {
        await artifactWriter(artifactPath, buildArtifact());
        artifactRetryDelayMs = ARTIFACT_RETRY_MIN_DELAY_MS;
      } catch (error) {
        artifactDirty = true;
        if (isE2EFileReplaceConflict(error)) scheduleArtifactRetry();
        throw error;
      }
    }
  };

  /** Mark dirty and join the single write loop; the returned promise settles when the write covering this change completes or fails. */
  const writeArtifact = () => {
    artifactDirty = true;
    artifactWriteLoop ??= runArtifactWrites().finally(() => {
      artifactWriteLoop = undefined;
    });
    return artifactWriteLoop;
  };

  function scheduleArtifactRetry() {
    if (artifactWritesClosed || artifactRetryTimer) return;
    const delayMs = artifactRetryDelayMs;
    artifactRetryDelayMs = Math.min(delayMs * 2, ARTIFACT_RETRY_MAX_DELAY_MS);
    artifactRetryTimer = setTimeout(() => {
      artifactRetryTimer = undefined;
      if (artifactWritesClosed || !artifactDirty) return;
      // A background catch-up write has no caller to settle: occupancy conflicts are already rescheduled inside the loop; other errors keep dirty
      // and are thrown by stop()'s final write.
      void writeArtifact().catch((error: unknown) => {
        console.warn(
          `[upstream-replay] capture snapshot retry failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, delayMs);
  }

  /** Stop background catch-up writes and wait for in-flight writes to settle; after that writeArtifact only writes once, throwing directly on failure. */
  const closeArtifactWrites = async () => {
    artifactWritesClosed = true;
    clearTimeout(artifactRetryTimer);
    artifactRetryTimer = undefined;
    await artifactWriteLoop?.catch(() => undefined);
  };

  // A snapshot mid-request that hits an occupancy conflict only warns and the request replays as usual (the old implementation turned it into a 500, and the BG46 ledger
  // kept fixtureId=null records); the catch-up write is the write loop's job. Other write errors still end the request per the original contract.
  const writeArtifactSnapshot = () =>
    writeArtifact().catch((error: unknown) => {
      if (!isE2EFileReplaceConflict(error)) throw error;
      console.warn(
        `[upstream-replay] capture snapshot deferred (file locked): ${error instanceof Error ? error.message : String(error)}`,
      );
    });

  const server = createServer((request, response) => {
    // The control side does not enter the model request ledger; each independent replay server only releases its own currently waiting fixtures.
    if (request.method === "GET" && request.url === "/__e2e__/gates") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify([...gates.keys()]));
      return;
    }
    if (request.method === "POST" && request.url?.startsWith("/__e2e__/release/")) {
      const gate = gates.get(request.url.slice("/__e2e__/release/".length));
      response.statusCode = gate ? 204 : 409;
      gate?.release();
      response.end();
      return;
    }
    void handleReplayRequest(request, response, {
      baseUrl,
      fixtureMatchCounts,
      fixtures,
      records,
      writeArtifact: writeArtifactSnapshot,
      holdStream,
    }).catch((error: unknown) => {
      // Bug root cause: the old handler was a bare `void Promise`, so when the capture write threw, nobody
      // settled the response and the provider could only wait on the socket forever. An evidence channel failure must end the request explicitly.
      closeReplayResponseAfterHandlerError(response, error);
    });
  });

  await new Promise<void>((resolveStart, rejectStart) => {
    server.listen(requestedPort, host, () => {
      const address = server.address() as AddressInfo | null;
      if (!address) {
        rejectStart(new Error("Upstream replay server did not expose an address"));
        return;
      }
      serverPort = address.port;
      baseUrl = `http://${host}:${serverPort}`;
      resolveStart();
    });
    server.once("error", rejectStart);
  });
  try {
    await writeArtifact();
  } catch (error) {
    // Bug root cause: when the first artifact write failed after listen succeeded, the startup flow exited directly,
    // but the old implementation never closed the HTTP server, leaking the port and process handle across tests.
    // A cleanup error must not mask the original write error; also explicitly wait for the queue to settle before failing the caller.
    await closeServerListener(server).catch(() => undefined);
    await closeArtifactWrites();
    throw error;
  }

  return {
    artifactPath,
    baseUrl,
    host,
    port: serverPort,
    stop: () => {
      for (const gate of gates.values()) gate.cancel();
      return stopServer(server, closeArtifactWrites, writeArtifact);
    },
  };
}

async function handleReplayRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: {
    baseUrl: string;
    fixtureMatchCounts: Map<string, number>;
    fixtures: UpstreamReplayFixture[];
    records: MutableCaptureRecord[];
    writeArtifact(): Promise<void>;
    holdStream(id: string, response: ServerResponse): Promise<void>;
  },
) {
  const startedAt = new Date().toISOString();
  const requestBody = await readRequestBody(request);
  const requestText = requestBody.toString("utf-8");
  const requestJson = parseJson(requestText);
  const requestUrl = buildRequestUrl(request, context.baseUrl);
  const record: MutableCaptureRecord = {
    host: requestUrl.host,
    id: randomUUID(),
    method: request.method ?? "GET",
    path: requestUrl.pathname + requestUrl.search,
    protocol: requestUrl.protocol === "https:" ? "https" : "http",
    requestBodyBytes: requestBody.length,
    requestHeaders: sanitizeE2ENetworkCaptureHeaders(request.headers),
    requestJson: requestJson ? redactE2ENetworkCaptureJson(requestJson) : undefined,
    requestTextPreview: requestJson ? undefined : requestText,
    responseBodyBytes: 0,
    responseHeaders: {},
    startedAt,
    status: "pending",
    url: requestUrl.toString(),
  };
  context.records.push(record);
  await context.writeArtifact();

  const fixtureIndex = findFixtureIndex(
    context.fixtures,
    record,
    requestText,
    requestJson,
    context.fixtureMatchCounts,
  );
  const fixture = fixtureIndex >= 0 ? context.fixtures[fixtureIndex] : undefined;
  if (!fixture) {
    const body = JSON.stringify(
      {
        error: {
          message: `Missing Upstream e2e fixture for ${record.method} ${record.path}`,
        },
      },
      null,
      2,
    );
    await writeResponse(response, record, {
      body,
      headers: { "content-type": "application/json; charset=utf-8" },
      statusCode: 500,
      statusMessage: "Missing Fixture",
    });
    await context.writeArtifact();
    return;
  }
  context.fixtureMatchCounts.set(fixture.id, (context.fixtureMatchCounts.get(fixture.id) ?? 0) + 1);
  record.replay = {
    closeMode: fixture.response.closeMode ?? "end",
    fixtureId: fixture.id,
  };
  await context.writeArtifact();

  if (fixture.response.delayMs && fixture.response.delayMs > 0) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, fixture.response.delayMs));
  }

  if (fixture.response.events?.length) {
    await writeEventStreamResponse(response, record, {
      events: fixture.response.events,
      closeMode: fixture.response.closeMode ?? "end",
      headers: fixture.response.headers ?? {},
      statusCode: fixture.response.statusCode,
      statusMessage: fixture.response.statusMessage ?? "OK",
    });
  } else {
    const resolvedBody = resolveFixtureResponseBody(
      fixture.response,
      extractReplayVariables(requestText, requestJson),
      isStreamingRequest(requestJson),
    );
    if (
      resolvedBody.body.includes(BROWSER_FIXTURE_URL_REPLAY_TOKEN) ||
      resolvedBody.body.includes(LATEST_WORKFLOW_RUN_ID_REPLAY_TOKEN) ||
      /\{\{appControl(?:Target(?:Project)?Ref|Result:[^}]+)\}\}/u.test(resolvedBody.body)
    ) {
      // Fix reason: when the dynamic URL marker is missing or malformed, keeping the template would make the Browser tool
      // navigate to the literal `{{browserFixtureUrl}}`, which a compact summary could then mask as success.
      // replay must fail closed so fixture/request contract errors are directly visible.
      await writeResponse(response, record, {
        body: JSON.stringify({
          error: {
            message: resolvedBody.body.includes(BROWSER_FIXTURE_URL_REPLAY_TOKEN)
              ? "Missing E2E_BROWSER_FIXTURE_URL replay variable"
              : /\{\{appControl(?:Target(?:Project)?Ref|Result:[^}]+)\}\}/u.test(resolvedBody.body)
                ? "Missing authoritative App session ref replay variable"
                : "Missing workflow-hole run ID replay variable",
          },
        }),
        headers: { "content-type": "application/json; charset=utf-8" },
        statusCode: 500,
        statusMessage: "Missing Replay Variable",
      });
      // Bug root cause: after artifact writes became async, this fail-closed branch was still fire-and-forget;
      // when the Windows atomic replace finally fails, the rejection would escape the unified handler catch. Wait before returning,
      // so a diagnostic persistence failure settles within the request lifecycle and does not mask the already returned 500 business evidence.
      await context.writeArtifact();
      return;
    }
    await writeResponse(response, record, {
      body: resolvedBody.body,
      chunks: fixture.response.chunks,
      closeMode: fixture.response.closeMode,
      ...(fixture.response.releaseAfterChunks === undefined
        ? {}
        : {
            releaseAfterChunks: fixture.response.releaseAfterChunks,
            release: () => {
              if (fixture.metadata?.timingPolicy !== "controlled-stream")
                throw new Error("仅 controlled-stream 允许显式释放");
              return context.holdStream(fixture.id, response);
            },
          }),
      headers: resolvedBody.headers,
      statusCode: fixture.response.statusCode,
      statusMessage: fixture.response.statusMessage ?? "OK",
    });
  }
  if (fixture.replay?.consumeOnce) {
    context.fixtures.splice(fixtureIndex, 1);
  }
  await context.writeArtifact();
}

function closeReplayResponseAfterHandlerError(response: ServerResponse, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[upstream-replay] request handler failed: ${message}`);
  if (response.writableEnded || response.destroyed) {
    return;
  }
  if (response.headersSent) {
    response.destroy(error instanceof Error ? error : undefined);
    return;
  }
  const body = JSON.stringify({
    error: { message: `Upstream E2E replay handler failed: ${message}` },
  });
  response.writeHead(500, "Replay Handler Failed", {
    "content-length": String(Buffer.byteLength(body, "utf-8")),
    "content-type": "application/json; charset=utf-8",
  });
  response.end(body);
}

function resolveFixtureResponseBody(
  response: UpstreamReplayFixture["response"],
  variables: ReplayVariables,
  streaming: boolean,
): { body: string; headers: Record<string, string> } {
  if (response.body !== undefined) {
    return {
      body: applyReplayVariablesToString(response.body, variables),
      headers: response.headers ?? {},
    };
  }

  // Fix reason: the fixture's text/toolUse shorthand used to render as SSE unconditionally. Sidecar requests like the title
  // carry no stream:true, and the real protocol returns application/json; continuing to answer SSE would be recorded by the replay audit as
  // titleResponseFormatErrors. The response format follows the request's stream property.
  // chunks are raw bytes of the recorded/controlled stream and must stay streamed when present; request properties must not rewrite them.
  const streamBody = streaming || (response.chunks?.length ?? 0) > 0;
  const responseHeaders = streamBody
    ? withEventStreamHeaders(response.headers)
    : withJsonHeaders(response.headers);

  if (response.toolUses?.length) {
    const toolUses = response.toolUses.map((toolUse) => resolveReplayToolUse(toolUse, variables));
    return {
      body: streamBody ? buildToolUsesSseBody(toolUses) : buildToolUsesMessageBody(toolUses),
      headers: responseHeaders,
    };
  }

  if (response.toolUse) {
    const toolUse = resolveReplayToolUse(response.toolUse, variables);
    return {
      body: streamBody ? buildToolUseSseBody(toolUse) : buildToolUsesMessageBody([toolUse]),
      headers: responseHeaders,
    };
  }

  if (response.text !== undefined) {
    const text = resolveReplayText(response.text, variables);
    return {
      body: streamBody ? buildTextSseBody(text) : buildTextMessageBody(text),
      headers: responseHeaders,
    };
  }

  return {
    body: "",
    headers: response.headers ?? {},
  };
}

function isStreamingRequest(requestJson: unknown): boolean {
  return (
    typeof requestJson === "object" &&
    requestJson !== null &&
    (requestJson as { stream?: unknown }).stream === true
  );
}

function extractReplayVariables(requestText: string, requestJson: unknown): ReplayVariables {
  const requestContent = `${requestText}\n${JSON.stringify(requestJson ?? {})}`;
  const browserTabIds = readLatestBrowserTabIds(requestJson);
  return {
    appControlTargetRef: readAppControlTargetRef(requestContent, requestJson),
    appControlResults: readAppControlResults(requestJson),
    browserFixtureUrl: readBrowserFixtureUrl(requestContent),
    ...browserTabIds,
    latestAgentId: readLatestAgentId(requestContent),
    latestBashTaskId: readLatestBashTaskId(requestContent),
    memoryRoot: readMemoryRoot(requestContent),
    latestAutomationId: readLatestAutomationId(requestJson),
    // Workflow run IDs are generated by the real tool; only the latest blank-padding notification is taken, and no random ID may be hardcoded in the fixture.
    latestWorkflowRunId: [
      ...requestContent.matchAll(/<workflow-hole>[\s\S]*?<run-id>([^<]+)<\/run-id>/gu),
    ].at(-1)?.[1],
    // Escalation issue ids (`dwfq-...`) are likewise generated by the real run; only the latest `<workflow-escalation>` notification is taken.
    latestWorkflowQuestionId: [
      ...requestContent.matchAll(
        /<workflow-escalation>[\s\S]*?<question-id>([^<]+)<\/question-id>/gu,
      ),
    ].at(-1)?.[1],
  };
}

/** The SCT lifecycle only parses the specified tool's structured success result; never fabricate a ref or operation from the prompt. */
function readAppControlResults(request: unknown): Record<string, unknown> {
  const results: Record<string, unknown> = {};
  const messages = (request as { messages?: Array<{ role?: string; content?: unknown }> })
    ?.messages;
  for (const message of messages ?? []) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (
        block?.type !== "tool_result" ||
        block.is_error ||
        !/^toolu_sct\d+_/u.test(block.tool_use_id)
      )
        continue;
      const text =
        typeof block.content === "string"
          ? block.content
          : Array.isArray(block.content)
            ? block.content
                .filter((part: { type?: string }) => part?.type === "text")
                .map((part: { text: string }) => part.text)
                .join("\n")
            : "";
      try {
        results[block.tool_use_id] = JSON.parse(text);
      } catch {
        /* Do not guess unstructured results. */
      }
    }
  }
  return results;
}

/** SCT cases take the full ref only from the real tool result; the user marker only selects the sessionId and constructs no auth fields. */
function readAppControlTargetRef(
  text: string,
  request: unknown,
): Record<string, unknown> | undefined {
  const sessionId = text.match(/E2E_SCT(?:03|07)_TARGET_SESSION_ID:([A-Za-z0-9_-]+)/u)?.[1];
  if (!sessionId || !request || typeof request !== "object") return;
  const messages = (request as { messages?: unknown[] }).messages;
  if (!Array.isArray(messages)) return;
  let ref: Record<string, unknown> | undefined;
  const inspectResult = (value: unknown): void => {
    if (typeof value === "string") {
      try {
        inspectResult(JSON.parse(value));
      } catch {
        /* Do not guess references from unstructured results. */
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(inspectResult);
      return;
    }
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (
      node.kind === "app" &&
      node.sessionId === sessionId &&
      typeof node.workspacePath === "string" &&
      typeof node.sourceServerId === "string"
    )
      ref = node;
    for (const child of Object.values(node)) inspectResult(child);
  };
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const row = message as { role?: string; content?: unknown };
    if (row.role === "tool") inspectResult(row.content);
    else if (Array.isArray(row.content)) {
      for (const block of row.content) {
        if (block && typeof block === "object" && block.type === "tool_result")
          inspectResult(block.content);
      }
    }
  }
  return ref;
}

function readLatestBrowserTabIds(
  value: unknown,
): Pick<ReplayVariables, "latestBrowserTabAId" | "latestBrowserTabBId" | "latestBrowserTabId"> {
  const ids = {
    e2eBrowserTabAId: [] as string[],
    e2eBrowserTabBId: [] as string[],
    e2eBrowserTabId: [] as string[],
  };
  const names = Object.keys(ids) as Array<keyof typeof ids>;
  const visit = (candidate: unknown): void => {
    if (typeof candidate === "string") {
      // Bug root cause: a real Node REPL tool_result is `=> { ... }\nStructured content:`,
      // not pure JSON that JSON.parse can take directly; only parse the explicit fields with the E2E namespace, avoiding
      // guessing ids from arbitrary tab text, so replay truly simulates the model reading the previous tool result.
      for (const name of names) {
        const pattern = new RegExp(`["']${name}["']\\s*:\\s*["']([^"']+)["']`, "gu");
        for (const match of candidate.matchAll(pattern)) {
          if (match[1]?.trim()) ids[name].push(match[1].trim());
        }
      }
      return;
    }
    if (Array.isArray(candidate)) {
      for (const item of candidate) visit(item);
      return;
    }
    if (!candidate || typeof candidate !== "object") return;
    for (const [key, child] of Object.entries(candidate)) {
      if (names.includes(key as keyof typeof ids) && typeof child === "string" && child.trim()) {
        ids[key as keyof typeof ids].push(child.trim());
      }
      visit(child);
    }
  };

  visit(value);
  return {
    latestBrowserTabAId: ids.e2eBrowserTabAId.at(-1),
    latestBrowserTabBId: ids.e2eBrowserTabBId.at(-1),
    latestBrowserTabId: ids.e2eBrowserTabId.at(-1),
  };
}

function readBrowserFixtureUrl(value: string): string | undefined {
  // Fix reason: the Browser Use E2E local HTTP server uses a random port, so provider replay
  // must backfill the real URL from the user marker, not rely on a fixed port or a public page that adds concurrency/network jitter.
  const match = value.match(
    /E2E_BROWSER_FIXTURE_URL:(https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/[^\s"'<>),]*)/u,
  );
  return match?.[1];
}

function readLatestAgentId(value: string): string | undefined {
  const matches = [...value.matchAll(/agentId:\s*(agent_[A-Za-z0-9_-]+)/gu)];
  return matches.at(-1)?.[1];
}

function readLatestBashTaskId(value: string): string | undefined {
  // Bash task IDs differ every run; backfill only from the real launch result, and never treat an Agent ID as a Bash ID.
  const matches = [
    ...value.matchAll(/Command running in background with ID:\s*([A-Za-z0-9_-]+)\./gu),
  ];
  return matches.at(-1)?.[1];
}

function readMemoryRoot(value: string): string | undefined {
  // The Memory root is computed by Runtime per workspace, so the fixture cannot hardcode a local absolute path.
  // Only extract the path from an existing Memory prompt that already entered the provider request and backfill the tool input.
  const matches = [
    ...value.matchAll(/persistent(?:,\s*)? file-based memory(?: system)? at `([^`]+?)[/\\]`/giu),
  ];
  return matches.at(-1)?.[1];
}

function readLatestAutomationId(value: unknown): string | undefined {
  const ids: string[] = [];
  const visit = (candidate: unknown): void => {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          visit(JSON.parse(trimmed) as unknown);
          return;
        } catch {
          // tool_result may be text with leading and trailing explanation; keep using a regex to extract the JSON fields from it.
        }
      }
      for (const match of candidate.matchAll(
        /["'](?:automationId|automation_id)["']\s*:\s*["']([^"']+)["']/gu,
      )) {
        if (match[1]?.trim()) ids.push(match[1].trim());
      }
      return;
    }
    if (Array.isArray(candidate)) {
      for (const item of candidate) visit(item);
      return;
    }
    if (!candidate || typeof candidate !== "object") return;
    for (const [key, child] of Object.entries(candidate)) {
      if (
        (key === "automationId" || key === "automation_id") &&
        typeof child === "string" &&
        child.trim()
      ) {
        ids.push(child.trim());
      }
      visit(child);
    }
  };

  visit(value);
  return ids.at(-1);
}

function resolveReplayToolUse(
  toolUse: UpstreamReplayToolUseResponse,
  variables: ReplayVariables,
): UpstreamReplayToolUseResponse {
  return {
    ...toolUse,
    id: toolUse.id === undefined ? undefined : applyReplayVariablesToString(toolUse.id, variables),
    input: applyReplayVariables(toolUse.input, variables) as Record<string, unknown>,
    messageId:
      toolUse.messageId === undefined
        ? undefined
        : applyReplayVariablesToString(toolUse.messageId, variables),
  };
}

function resolveReplayText(
  textResponse: UpstreamReplayTextResponse | string,
  variables: ReplayVariables,
): UpstreamReplayTextResponse | string {
  if (typeof textResponse === "string") {
    return applyReplayVariablesToString(textResponse, variables);
  }
  return {
    ...textResponse,
    id:
      textResponse.id === undefined
        ? undefined
        : applyReplayVariablesToString(textResponse.id, variables),
    text: applyReplayVariablesToString(textResponse.text, variables),
  };
}

function applyReplayVariables(value: unknown, variables: ReplayVariables): unknown {
  if (typeof value === "string") {
    // Read only the whitelisted fields of the SCT receipt at existing tool-argument replacement points, keeping object types and full identity.
    // session.sessionId verifies the tool's session ID spelling: the ID still comes from the real result, not assembled by the fixture.
    const result = value.match(
      /^\{\{appControlResult:(toolu_sct\d+_[A-Za-z0-9_]+)\.(session(?:\.sessionId)?|operation(?:\.commandId)?|projects\.\d+\.project|messages\.(?:\d+|firstAssistant)\.id|nextCursor|summary\.executionId)\}\}$/u,
    );
    if (result) {
      let selected = variables.appControlResults?.[result[1]!];
      for (const key of result[2]!.split(".")) {
        // History contains model-only user messages, so a fixed index would pick the wrong fork point; take the first assistant by role from the real result only.
        if (key === "firstAssistant" && Array.isArray(selected)) {
          selected = selected.find((message) => message?.role === "assistant");
        } else {
          selected =
            selected && typeof selected === "object" && Object.hasOwn(selected, key)
              ? (selected as Record<string, unknown>)[key]
              : undefined;
        }
      }
      if (selected !== undefined) return selected;
    }
    if (value === "{{appControlTargetRef}}" && variables.appControlTargetRef)
      return variables.appControlTargetRef;
    // Spec 0.11: the tool surface only takes sessionId, so the target also only takes the ID from the real reference; assembling by title or path is still not allowed.
    if (
      value === "{{appControlTargetSessionId}}" &&
      typeof variables.appControlTargetRef?.sessionId === "string"
    )
      return variables.appControlTargetRef.sessionId;
    // SCT07's explicit project filtering likewise reuses the full reference returned by the real list; project identity must not be assembled by path or title.
    if (value === "{{appControlTargetProjectRef}}" && variables.appControlTargetRef?.project)
      return variables.appControlTargetRef.project;
    return applyReplayVariablesToString(value, variables);
  }
  if (Array.isArray(value)) {
    return value.map((item) => applyReplayVariables(item, variables));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, applyReplayVariables(child, variables)]),
  );
}

function applyReplayVariablesToString(value: string, variables: ReplayVariables): string {
  let resolved = value;
  if (variables.latestBrowserTabId !== undefined) {
    resolved = resolved
      .split(LATEST_BROWSER_TAB_ID_REPLAY_TOKEN)
      .join(variables.latestBrowserTabId);
  }
  if (variables.latestBrowserTabAId !== undefined) {
    resolved = resolved
      .split(LATEST_BROWSER_TAB_A_ID_REPLAY_TOKEN)
      .join(variables.latestBrowserTabAId);
  }
  if (variables.latestBrowserTabBId !== undefined) {
    resolved = resolved
      .split(LATEST_BROWSER_TAB_B_ID_REPLAY_TOKEN)
      .join(variables.latestBrowserTabBId);
  }
  if (variables.latestAgentId !== undefined) {
    resolved = resolved.split(LATEST_AGENT_ID_REPLAY_TOKEN).join(variables.latestAgentId);
  }
  if (variables.latestBashTaskId !== undefined) {
    resolved = resolved.split(LATEST_BASH_TASK_ID_REPLAY_TOKEN).join(variables.latestBashTaskId);
  }
  if (variables.memoryRoot !== undefined) {
    resolved = resolved.split(MEMORY_ROOT_REPLAY_TOKEN).join(variables.memoryRoot);
  }
  if (variables.latestAutomationId !== undefined) {
    resolved = resolved.split(LATEST_AUTOMATION_ID_REPLAY_TOKEN).join(variables.latestAutomationId);
  }
  if (variables.latestWorkflowRunId !== undefined) {
    resolved = resolved
      .split(LATEST_WORKFLOW_RUN_ID_REPLAY_TOKEN)
      .join(variables.latestWorkflowRunId);
  }
  if (variables.latestWorkflowQuestionId !== undefined) {
    resolved = resolved
      .split(LATEST_WORKFLOW_QUESTION_ID_REPLAY_TOKEN)
      .join(variables.latestWorkflowQuestionId);
  }
  if (variables.browserFixtureUrl !== undefined) {
    resolved = resolved.split(BROWSER_FIXTURE_URL_REPLAY_TOKEN).join(variables.browserFixtureUrl);
  }
  return resolved;
}

function withEventStreamHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  return {
    "cache-control": "no-cache",
    "content-type": "text/event-stream; charset=utf-8",
    ...headers,
  };
}

function withJsonHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  // A non-streamed response's content-type must be the authoritative value; the fixture's SSE headers must not leak into a JSON response.
  return {
    ...headers,
    "content-type": "application/json; charset=utf-8",
  };
}

function buildToolUseSseBody(toolUse: UpstreamReplayToolUseResponse): string {
  return buildToolUsesSseBody([toolUse]);
}

function buildToolUsesSseBody(toolUses: UpstreamReplayToolUseResponse[]): string {
  const firstToolUse = toolUses[0];
  const messageId = firstToolUse?.messageId ?? `msg_${sanitizeSseId(firstToolUse?.name ?? "tool")}`;
  const inputTokens = firstToolUse?.inputTokens;
  const outputTokens = toolUses.reduce((sum, toolUse) => sum + (toolUse.outputTokens ?? 16), 0);
  return [
    sseEvent("message_start", {
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model: firstToolUse?.model ?? DEFAULT_REPLAY_MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: replayUsage(inputTokens, 0),
      },
    }),
    ...toolUses.flatMap((toolUse, index) => buildToolUseContentBlockEvents(toolUse, index)),
    sseEvent("message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: "tool_use",
        stop_sequence: null,
      },
      usage: replayUsage(inputTokens, outputTokens),
    }),
    sseEvent("message_stop", { type: "message_stop" }),
  ].join("");
}

function buildToolUseContentBlockEvents(
  toolUse: UpstreamReplayToolUseResponse,
  index: number,
): string[] {
  const toolCallId = toolUse.id ?? `toolu_${sanitizeSseId(toolUse.name)}`;
  const inputJson = JSON.stringify(toolUse.input);
  return [
    sseEvent("content_block_start", {
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: toolCallId,
        name: toolUse.name,
        input: {},
      },
    }),
    sseEvent("content_block_delta", {
      type: "content_block_delta",
      index,
      delta: {
        type: "input_json_delta",
        partial_json: inputJson,
      },
    }),
    sseEvent("content_block_stop", {
      type: "content_block_stop",
      index,
    }),
  ];
}

function buildTextSseBody(textResponse: UpstreamReplayTextResponse | string): string {
  const text = typeof textResponse === "string" ? textResponse : textResponse.text;
  const id =
    typeof textResponse === "string"
      ? "msg_upstream_e2e_text"
      : (textResponse.id ?? "msg_upstream_e2e_text");
  const model =
    typeof textResponse === "string"
      ? DEFAULT_REPLAY_MODEL
      : (textResponse.model ?? DEFAULT_REPLAY_MODEL);
  const inputTokens = typeof textResponse === "string" ? undefined : textResponse.inputTokens;
  const outputTokens = typeof textResponse === "string" ? undefined : textResponse.outputTokens;

  return [
    sseEvent("message_start", {
      type: "message_start",
      message: {
        id,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: replayUsage(inputTokens, 0),
      },
    }),
    sseEvent("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "text",
        text: "",
      },
    }),
    sseEvent("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: {
        type: "text_delta",
        text,
      },
    }),
    sseEvent("content_block_stop", {
      type: "content_block_stop",
      index: 0,
    }),
    sseEvent("message_delta", {
      type: "message_delta",
      delta: {
        stop_reason: "end_turn",
        stop_sequence: null,
      },
      usage: replayUsage(inputTokens, outputTokens ?? 12),
    }),
    sseEvent("message_stop", { type: "message_stop" }),
  ].join("");
}

function buildToolUsesMessageBody(toolUses: UpstreamReplayToolUseResponse[]): string {
  const firstToolUse = toolUses[0];
  const messageId = firstToolUse?.messageId ?? `msg_${sanitizeSseId(firstToolUse?.name ?? "tool")}`;
  const inputTokens = firstToolUse?.inputTokens;
  const outputTokens = toolUses.reduce((sum, toolUse) => sum + (toolUse.outputTokens ?? 16), 0);
  return JSON.stringify({
    id: messageId,
    type: "message",
    role: "assistant",
    model: firstToolUse?.model ?? DEFAULT_REPLAY_MODEL,
    content: toolUses.map((toolUse) => ({
      type: "tool_use",
      id: toolUse.id ?? `toolu_${sanitizeSseId(toolUse.name)}`,
      name: toolUse.name,
      input: toolUse.input,
    })),
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: replayUsage(inputTokens, outputTokens),
  });
}

function buildTextMessageBody(textResponse: UpstreamReplayTextResponse | string): string {
  const text = typeof textResponse === "string" ? textResponse : textResponse.text;
  const id =
    typeof textResponse === "string"
      ? "msg_upstream_e2e_text"
      : (textResponse.id ?? "msg_upstream_e2e_text");
  const model =
    typeof textResponse === "string"
      ? DEFAULT_REPLAY_MODEL
      : (textResponse.model ?? DEFAULT_REPLAY_MODEL);
  const inputTokens = typeof textResponse === "string" ? undefined : textResponse.inputTokens;
  const outputTokens = typeof textResponse === "string" ? undefined : textResponse.outputTokens;
  return JSON.stringify({
    id,
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: replayUsage(inputTokens, outputTokens ?? 12),
  });
}

function replayUsage(inputTokens = 128, outputTokens = 0) {
  return {
    input_tokens: inputTokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    output_tokens: outputTokens,
    service_tier: "standard",
  };
}

function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function sanitizeSseId(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

async function writeResponse(
  response: ServerResponse,
  record: MutableCaptureRecord,
  fixtureResponse: {
    body: string;
    chunks?: UpstreamReplayResponseChunk[];
    closeMode?: UpstreamReplayCloseMode;
    releaseAfterChunks?: number | number[];
    release?: () => Promise<void>;
    headers: Record<string, string>;
    statusCode: number;
    statusMessage: string;
  },
) {
  const responseChunks = normalizeReplayChunks(fixtureResponse.chunks);
  const destroyStream = fixtureResponse.closeMode === "destroy";
  // A fixture carrying both text/chunks actually sends chunks, and the evidence must record the bytes truly sent.
  const responseBody =
    responseChunks.length > 0
      ? Buffer.concat(responseChunks.map((chunk) => chunk.body))
      : Buffer.from(fixtureResponse.body, "utf-8");
  const responseHeaders = sanitizeResponseHeaders(fixtureResponse.headers);
  if (responseChunks.length === 0 && !destroyStream) {
    responseHeaders["content-length"] = String(responseBody.length);
  } else {
    delete responseHeaders["content-length"];
  }
  response.writeHead(fixtureResponse.statusCode, fixtureResponse.statusMessage, responseHeaders);
  let actualOffsets: number[] | undefined;
  if (responseChunks.length > 0) {
    // Boundaries are validated uniformly at load time; each segment of one response creates its own gate, and releasing an earlier segment does not pre-release a later one.
    actualOffsets = await writeReplayChunks(response, responseChunks, fixtureResponse);
    if (!destroyStream) response.end();
  } else if (destroyStream) {
    await writeResponseChunk(response, responseBody);
  } else {
    response.end(responseBody);
  }

  record.status = destroyStream ? "error" : "complete";
  record.completedAt = new Date().toISOString();
  record.durationMs = durationMs(record.startedAt, record.completedAt);
  record.statusCode = fixtureResponse.statusCode;
  record.statusMessage = fixtureResponse.statusMessage;
  record.responseBodyBytes = responseBody.length;
  record.responseHeaders = sanitizeE2ENetworkCaptureHeaders(responseHeaders);
  record.responseTextPreview = redactE2ENetworkCaptureJsonText(responseBody.toString("utf-8"));
  if (responseChunks.length > 0) {
    record.responseChunkTimeline = responseChunks.map((chunk, index) => ({
      base64: chunk.body.toString("base64"),
      byteLength: chunk.byteLength,
      offsetMs: fixtureResponse.release ? actualOffsets![index]! : chunk.offsetMs,
    }));
  }
  if (destroyStream) {
    // chunks/body and events must honor the same fault contract; marking destroy in the artifact
    // but ending normally would turn a network interruption test into a normal EOF and produce the wrong conclusion of "product falsely completed".
    record.error = "Replay fixture destroyed SSE response stream";
    response.destroy();
  }
}

async function writeReplayChunks(
  response: ServerResponse,
  chunks: NormalizedReplayChunk[],
  control?: { releaseAfterChunks?: number | number[]; release?: () => Promise<void> },
) {
  let previousOffsetMs = 0;
  const startedAt = Date.now();
  const actualOffsets: number[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const boundary = control?.releaseAfterChunks;
    if (
      (Array.isArray(boundary) ? boundary.includes(index) : index === boundary) &&
      control?.release
    ) {
      await control.release();
      // Only the released segment's artificial slow window is removed; later chunk spacing and content stay untouched.
      previousOffsetMs = chunk.offsetMs;
    }
    const delayMs = Math.max(0, chunk.offsetMs - previousOffsetMs);
    if (delayMs > 0) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
    }
    previousOffsetMs = chunk.offsetMs;
    actualOffsets.push(Date.now() - startedAt);
    // Wait for the write to complete before entering the next frame / destroying the connection, so the last frame is not dropped while sitting only in the user-space queue.
    await writeResponseChunk(response, chunk.body);
  }
  return actualOffsets;
}

interface NormalizedReplayChunk {
  body: Buffer;
  byteLength: number;
  offsetMs: number;
}

function normalizeReplayChunks(
  chunks: UpstreamReplayResponseChunk[] | undefined,
): NormalizedReplayChunk[] {
  return (
    chunks
      ?.map((chunk) => {
        const body =
          chunk.base64 !== undefined
            ? Buffer.from(chunk.base64, "base64")
            : Buffer.from(chunk.text ?? "", "utf-8");
        return {
          body,
          byteLength: chunk.byteLength ?? body.length,
          offsetMs: Math.max(0, Math.round(chunk.offsetMs)),
        };
      })
      .filter((chunk) => chunk.body.length > 0) ?? []
  );
}

async function writeEventStreamResponse(
  response: ServerResponse,
  record: MutableCaptureRecord,
  fixtureResponse: {
    closeMode: UpstreamReplayCloseMode;
    events: E2ENetworkCaptureResponseEvent[];
    headers: Record<string, string>;
    statusCode: number;
    statusMessage: string;
  },
) {
  const responseHeaders = sanitizeResponseHeaders(fixtureResponse.headers);
  delete responseHeaders["content-length"];
  response.writeHead(fixtureResponse.statusCode, fixtureResponse.statusMessage, responseHeaders);

  const startedAtMs = Date.now();
  const sortedEvents = [...fixtureResponse.events].sort(
    (left, right) => left.offsetMs - right.offsetMs || left.sequence - right.sequence,
  );
  const chunks: string[] = [];
  const replayedEvents: E2ENetworkCaptureResponseEvent[] = [];

  for (const event of sortedEvents) {
    const elapsedMs = Date.now() - startedAtMs;
    const waitMs = Math.max(0, event.offsetMs - elapsedMs);
    if (waitMs > 0) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, waitMs));
    }

    const text = event.text;
    await writeResponseChunk(response, text);
    chunks.push(text);
    replayedEvents.push({
      byteLength: Buffer.byteLength(text, "utf-8"),
      offsetMs: Math.max(0, Date.now() - startedAtMs),
      ...(event.partial ? { partial: true } : {}),
      sequence: replayedEvents.length,
      text,
    });
  }

  const body = chunks.join("");
  record.status = fixtureResponse.closeMode === "destroy" ? "error" : "complete";
  record.completedAt = new Date().toISOString();
  record.durationMs = durationMs(record.startedAt, record.completedAt);
  record.statusCode = fixtureResponse.statusCode;
  record.statusMessage = fixtureResponse.statusMessage;
  record.responseBodyBytes = Buffer.byteLength(body, "utf-8");
  record.responseEvents = replayedEvents;
  record.responseHeaders = sanitizeE2ENetworkCaptureHeaders(responseHeaders);
  record.responseTextPreview = redactE2ENetworkCaptureJsonText(body);
  record.replay = {
    ...record.replay,
    closeMode: fixtureResponse.closeMode,
  };

  if (fixtureResponse.closeMode === "destroy") {
    // Fix reason: an SSE fault case needs to distinguish "provider ended normally but content is incomplete" from
    // "the connection broke abnormally mid-stream". This destroys the socket explicitly per the fixture and marks the artifact as error,
    // so later E2E can build the broken-stream semantics deterministically instead of relying on real network jitter.
    record.error = "Replay fixture destroyed SSE response stream";
    response.destroy();
    return;
  }

  response.end();
}

function writeResponseChunk(response: ServerResponse, text: string | Buffer): Promise<void> {
  return new Promise((resolveWrite, rejectWrite) => {
    response.write(text, (error) => {
      if (error) {
        rejectWrite(error);
        return;
      }
      resolveWrite();
    });
  });
}

export function findFixtureIndex(
  fixtures: UpstreamReplayFixture[],
  record: Pick<E2ENetworkCaptureRecord, "method" | "path">,
  requestText: string,
  requestJson: unknown,
  fixtureMatchCounts: ReadonlyMap<string, number>,
) {
  return fixtures.findIndex((fixture) => {
    // Replay needs to express the timing of "the same kind of request fails N times, then succeeds".
    // maxMatches only affects test fixture matching; it does not enter the product protocol.
    if (
      fixture.maxMatches !== undefined &&
      (fixtureMatchCounts.get(fixture.id) ?? 0) >= fixture.maxMatches
    ) {
      return false;
    }

    const expectedMethod = fixture.match.method?.toUpperCase();
    if (expectedMethod && expectedMethod !== record.method.toUpperCase()) {
      return false;
    }
    if (fixture.match.pathIncludes && !record.path.includes(fixture.match.pathIncludes)) {
      return false;
    }

    const latestUserMessageText =
      fixture.match.lastUserMessageIncludes || fixture.match.lastUserMessageExcludes
        ? readLatestUserMessageText(requestJson)
        : "";

    return (
      (fixture.match.bodyIncludes?.every(
        (text) => requestText.includes(text) || captureContainsText(requestJson, text),
      ) ??
        true) &&
      (fixture.match.bodyExcludes?.every(
        (text) => !requestText.includes(text) && !captureContainsText(requestJson, text),
      ) ??
        true) &&
      (fixture.match.lastUserMessageIncludes?.every((text) =>
        latestUserMessageText.includes(text),
      ) ??
        true) &&
      (fixture.match.lastUserMessageExcludes?.every(
        (text) => !latestUserMessageText.includes(text),
      ) ??
        true)
    );
  });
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
      if (typeof text === "string") {
        return text;
      }
      // Fix reason: Anthropic Messages continuation puts tool results in user/tool_result.content,
      // and the old implementation read only text, so the fixture could only search the whole body for the marker; while the tool code itself
      // also contains the success marker, which would mismatch a real failure result as a successful continuation.
      if ((part as { type?: unknown }).type === "tool_result") {
        return readMessageContentText((part as { content?: unknown }).content);
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function loadFixtureFile(
  path: string,
  fixtureVariables: Readonly<Record<string, string>> = {},
): UpstreamReplayFixture[] {
  const resolvedPath = resolve(path);
  const parsed = JSON.parse(readFileSync(resolvedPath, "utf-8")) as
    | UpstreamReplayFixtureFile
    | E2ENetworkCaptureArtifact;
  if (isUpstreamReplayFixtureFile(parsed)) {
    return applyFixtureVariables(parsed.fixtures, fixtureVariables) as UpstreamReplayFixture[];
  }
  if (isNetworkCaptureArtifact(parsed)) {
    return applyFixtureVariables(
      convertCaptureArtifactToFixtures(parsed, resolvedPath),
      fixtureVariables,
    ) as UpstreamReplayFixture[];
  }
  throw new Error(`Invalid Upstream e2e replay fixture: ${path}`);
}

function applyFixtureVariables(
  value: unknown,
  variables: Readonly<Record<string, string>>,
): unknown {
  if (typeof value === "string") {
    return Object.entries(variables).reduce(
      (resolvedValue, [name, replacement]) => resolvedValue.split(`{{${name}}}`).join(replacement),
      value,
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => applyFixtureVariables(item, variables));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, applyFixtureVariables(child, variables)]),
  );
}

function isUpstreamReplayFixtureFile(
  value: UpstreamReplayFixtureFile | E2ENetworkCaptureArtifact,
): value is UpstreamReplayFixtureFile {
  return value.version === 1 && Array.isArray((value as UpstreamReplayFixtureFile).fixtures);
}

function isNetworkCaptureArtifact(
  value: UpstreamReplayFixtureFile | E2ENetworkCaptureArtifact,
): value is E2ENetworkCaptureArtifact {
  return value.version === 1 && Array.isArray((value as E2ENetworkCaptureArtifact).records);
}

function convertCaptureArtifactToFixtures(
  artifact: E2ENetworkCaptureArtifact,
  sourcePath: string,
): UpstreamReplayFixture[] {
  const fixtures = artifact.records
    .filter((record) => record.status === "complete" && record.statusCode)
    .filter(
      (record) =>
        record.responseTextPreview ||
        record.responseChunkTimeline?.length ||
        record.responseEvents?.length,
    )
    .map((record, index) => {
      const responseBody = resolveCapturedResponseBody(record);
      return {
        id: `capture-${String(index + 1).padStart(3, "0")}-${record.id}`,
        description: `Captured replay response from ${sourcePath}`,
        match: {
          method: record.method,
          pathIncludes: capturePathname(record),
        },
        replay: {
          consumeOnce: true,
        },
        captured: {
          capturedAt: record.completedAt ?? record.startedAt,
          requestBodyBytes: record.requestBodyBytes,
          responseBodyBytes: record.responseBodyBytes,
          statusCode: record.statusCode,
          url: record.url,
        },
        response: {
          body: responseBody,
          chunks: record.responseChunkTimeline?.map(captureChunkToReplayChunk),
          events: record.responseEvents,
          headers: record.responseHeaders,
          statusCode: record.statusCode ?? 200,
          statusMessage: record.statusMessage,
        },
      } satisfies UpstreamReplayFixture;
    });

  if (fixtures.length === 0) {
    throw new Error(`Upstream capture artifact has no replayable records: ${sourcePath}`);
  }
  return fixtures;
}

function resolveCapturedResponseBody(record: E2ENetworkCaptureRecord) {
  if (record.responseTextPreview && !record.responseBodyTruncated) {
    return record.responseTextPreview;
  }
  if (record.responseEvents?.length) {
    return record.responseEvents.map((event) => event.text).join("");
  }
  if (record.responseChunkTimeline?.length && !record.responseChunkTimelineTruncated) {
    return Buffer.concat(
      record.responseChunkTimeline.map((chunk) => Buffer.from(chunk.base64, "base64")),
    ).toString("utf-8");
  }
  return record.responseTextPreview ?? "";
}

function captureChunkToReplayChunk(chunk: E2ENetworkResponseChunk): UpstreamReplayResponseChunk {
  return {
    base64: chunk.base64,
    byteLength: chunk.byteLength,
    offsetMs: chunk.offsetMs,
  };
}

function capturePathname(record: E2ENetworkCaptureRecord) {
  try {
    return new URL(record.url).pathname;
  } catch {
    return record.path.split("?")[0] || record.path;
  }
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function buildRequestUrl(request: IncomingMessage, baseUrl: string): URL {
  const rawUrl = request.url ?? "/";
  if (/^https?:\/\//i.test(rawUrl)) {
    return new URL(rawUrl);
  }
  const path = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  return new URL(path, baseUrl);
}

function sanitizeResponseHeaders(headers: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const normalizedName = name.toLowerCase();
    if (normalizedName === "connection" || normalizedName === "transfer-encoding") {
      continue;
    }
    sanitized[normalizedName] = value;
  }
  return sanitized;
}

function parseJson(text: string): unknown {
  if (!text.trim()) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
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

function serializeRecord(record: MutableCaptureRecord): E2ENetworkCaptureRecord {
  return record;
}

function durationMs(startedAt: string, completedAt: string): number {
  return Math.max(0, Date.parse(completedAt) - Date.parse(startedAt));
}

async function stopServer(
  server: Server,
  closeArtifactWrites: () => Promise<void>,
  writeArtifact: () => Promise<void>,
): Promise<void> {
  await closeServerListener(server);
  // Stop background catch-up writes and wait for in-flight writes to settle first, then do the final write; a final write failure throws as usual.
  await closeArtifactWrites();
  await writeArtifact();
}

async function closeServerListener(server: Server): Promise<void> {
  await new Promise<void>((resolveStop, rejectStop) => {
    server.close((error) => {
      if (error) {
        rejectStop(error);
        return;
      }
      resolveStop();
    });
  });
}
