import { randomUUID } from "node:crypto";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createNodeReplBrowserBrokerProxy,
  createNodeReplCallLedger,
  type NodeReplBrowserBrokerProxy,
} from "../../src/call-ledger/contract.js";

// Spec: apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md, the browser proxy broker.
const UPSTREAM_TOKEN = "u".repeat(64);

function socketPath(name: string): string {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\zcode-ledger-test-${name}-${randomUUID()}`
    : join(tmpdir(), `zlt-${name}-${randomUUID()}.sock`);
}

/** Fake upstream browser broker: records received requests, replies one JSON line per respond. */
async function createUpstream(
  respond: (request: Record<string, unknown>, socket: Socket) => unknown,
): Promise<{
  path: string;
  requests: Record<string, unknown>[];
  closed: Promise<void>;
  close(): Promise<void>;
}> {
  const path = socketPath("upstream");
  const requests: Record<string, unknown>[] = [];
  let markClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  const server: Server = createServer((socket) => {
    let buffer = "";
    socket.on("close", () => markClosed());
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const request = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
      requests.push(request);
      const response = respond(request, socket);
      if (response !== undefined) socket.end(`${JSON.stringify(response)}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    path,
    requests,
    closed,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== "win32") await rm(path, { force: true });
    },
  };
}

/** Simulates the browser bridge in the Worker: sends one request line, reads one response line. */
async function send(
  path: string,
  request: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let buffer = "";
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      socket.destroy();
      resolve(JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>);
    });
    socket.once("error", reject);
  });
}

const trustedMeta = {
  runtime_scope: "main",
  session_id: "trusted-session",
  turn_id: "turn-1",
  trace_id: "trace-1",
  span_id: "span-1",
};

describe("node_repl browser broker proxy", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function startProxy(upstream?: { path: string }) {
    const ledger = createNodeReplCallLedger();
    const proxy: NodeReplBrowserBrokerProxy = createNodeReplBrowserBrokerProxy({
      ledger,
      platform: process.platform,
      ...(upstream ? { upstream: { socketPath: upstream.path, token: UPSTREAM_TOKEN } } : {}),
    });
    await proxy.ready;
    cleanups.push(() => proxy.close());
    return { ledger, proxy };
  }

  it("forwards with the upstream token and the call's own session context, ignoring the Worker's", async () => {
    const upstream = await createUpstream((request) => ({
      id: request.id,
      ok: true,
      browsers: [],
    }));
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);
    const id = randomUUID();

    const response = await send(proxy.connection.socketPath, {
      id,
      token: call.token,
      op: "list",
      // A cell bypassing the bridge can self-report any session; the proxy must rewrite it to the session of this call.
      runtimeScope: "main",
      sessionId: "someone-else",
    });

    expect(response).toEqual({ id, ok: true, browsers: [] });
    expect(upstream.requests).toEqual([
      {
        id,
        op: "list",
        token: UPSTREAM_TOKEN,
        runtimeScope: "main",
        sessionId: "trusted-session",
        turnId: "turn-1",
        trace: { traceId: "trace-1", spanId: "span-1" },
      },
    ]);
  });

  it("records a successful screenshot in the call's facts and forwards the response unchanged", async () => {
    const image = { base64: "AQID", mimeType: "image/png" };
    const upstream = await createUpstream((request) => ({
      id: request.id,
      ok: true,
      result: { ok: true, image },
    }));
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);
    const other = ledger.open({ ...trustedMeta, session_id: "other-session" });
    const id = randomUUID();

    const response = await send(proxy.connection.socketPath, {
      id,
      token: call.token,
      op: "execute",
      browserId: "browser-1",
      browserGeneration: 1,
      command: { method: "screenshot" },
    });

    expect(response).toEqual({ id, ok: true, result: { ok: true, image } });
    expect(call.facts.browserScreenshots).toEqual([image]);
    expect(other.facts.browserScreenshots).toEqual([]);
  });

  it("does not record failed screenshots or other commands", async () => {
    const upstream = await createUpstream((request) =>
      (request.command as { method?: string } | undefined)?.method === "screenshot"
        ? {
            id: request.id,
            ok: true,
            result: { ok: false, image: { base64: "AQID", mimeType: "image/png" } },
          }
        : {
            id: request.id,
            ok: true,
            result: { ok: true, image: { base64: "BAUG", mimeType: "image/png" } },
          },
    );
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);
    const base = { token: call.token, op: "execute", browserId: "browser-1", browserGeneration: 1 };

    await send(proxy.connection.socketPath, {
      ...base,
      id: randomUUID(),
      command: { method: "screenshot" },
    });
    await send(proxy.connection.socketPath, {
      ...base,
      id: randomUUID(),
      command: { method: "title" },
    });

    // Precondition: both requests were indeed forwarded upstream.
    expect(upstream.requests).toHaveLength(2);
    expect(call.facts.browserScreenshots).toEqual([]);
  });

  it("rejects unknown tokens and tokens of closed calls without reaching upstream", async () => {
    const upstream = await createUpstream((request) => ({
      id: request.id,
      ok: true,
      browsers: [],
    }));
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);
    call.close();

    for (const token of ["f".repeat(64), call.token]) {
      const id = randomUUID();
      expect(await send(proxy.connection.socketPath, { id, token, op: "list" })).toEqual({
        id,
        ok: false,
        error: "Node REPL browser broker request is not authorized",
      });
    }
    expect(upstream.requests).toEqual([]);
    expect(call.facts.browserUse).toBe(false);
  });

  // The session capability tag browser_use is measured per real attempt (session-features-header.md, the supplementary rules for BUA/CUA tags):
  // a list / execute with the this-call token reaching the proxy is recorded, regardless of the upstream result.
  it("records browserUse for list and execute requests whatever upstream answers", async () => {
    const upstream = await createUpstream((request, socket) => {
      if (request.op === "list") return { id: request.id, ok: true, browsers: [] };
      if ((request.command as { method?: string }).method === "navigate") {
        return { id: request.id, ok: false, error: "Browser is not connected" };
      }
      // Disconnects without an upstream response.
      socket.destroy();
      return undefined;
    });
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const base = { op: "execute", browserId: "browser-1", browserGeneration: 1 };
    const listed = ledger.open(trustedMeta);
    const rejected = ledger.open(trustedMeta);
    const dropped = ledger.open(trustedMeta);
    const untouched = ledger.open(trustedMeta);

    await send(proxy.connection.socketPath, { id: randomUUID(), token: listed.token, op: "list" });
    const rejectedResponse = await send(proxy.connection.socketPath, {
      ...base,
      id: randomUUID(),
      token: rejected.token,
      command: { method: "navigate", url: "https://example.test" },
    });
    const droppedResponse = await send(proxy.connection.socketPath, {
      ...base,
      id: randomUUID(),
      token: dropped.token,
      command: { method: "title" },
    });

    // Precondition: all three requests were forwarded upstream, and the last two did fail.
    expect(upstream.requests).toHaveLength(3);
    expect(rejectedResponse).toMatchObject({ ok: false, error: "Browser is not connected" });
    expect(droppedResponse).toMatchObject({
      ok: false,
      error: "Browser broker closed before returning a response",
    });
    expect(listed.facts.browserUse).toBe(true);
    expect(rejected.facts.browserUse).toBe(true);
    expect(dropped.facts.browserUse).toBe(true);
    expect(untouched.facts.browserUse).toBe(false);
  });

  it("records browserUse before the upstream check and only for list and execute", async () => {
    const { ledger, proxy } = await startProxy();
    const listed = ledger.open(trustedMeta);
    const other = ledger.open(trustedMeta);

    // Precondition: without an upstream, the proxy returns the original copy, and the request did reach the proxy.
    expect(
      await send(proxy.connection.socketPath, {
        id: randomUUID(),
        token: listed.token,
        op: "list",
      }),
    ).toMatchObject({
      ok: false,
      error: "Browser control is unavailable for this node_repl session",
    });
    await send(proxy.connection.socketPath, { id: randomUUID(), token: other.token, op: "close" });

    expect(listed.facts.browserUse).toBe(true);
    expect(other.facts.browserUse).toBe(false);
  });

  it("answers with the existing unavailable message when no upstream is configured", async () => {
    const { ledger, proxy } = await startProxy();
    const call = ledger.open(trustedMeta);
    const id = randomUUID();

    expect(await send(proxy.connection.socketPath, { id, token: call.token, op: "list" })).toEqual({
      id,
      ok: false,
      error: "Browser control is unavailable for this node_repl session",
    });
  });

  it("forwards a multi-megabyte screenshot intact and records it", async () => {
    // MR !3219 review SG-02: line reading must grow linearly with data size; large screenshots go through the main thread and must not stall other sessions.
    const image = { base64: "A".repeat(6 * 1024 * 1024), mimeType: "image/png" };
    const upstream = await createUpstream((request) => ({
      id: request.id,
      ok: true,
      result: { ok: true, image },
    }));
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);
    const id = randomUUID();

    const response = await send(proxy.connection.socketPath, {
      id,
      token: call.token,
      op: "execute",
      browserId: "browser-1",
      browserGeneration: 1,
      command: { method: "screenshot" },
    });

    expect((response.result as { image: { base64: string } }).image.base64).toHaveLength(
      image.base64.length,
    );
    expect(call.facts.browserScreenshots).toEqual([image]);
  });

  it("keeps the existing overflow messages for oversized requests and responses", async () => {
    // MR !3219 review SG-03: the over-limit copy follows the original wording - request over-limit is the copy of the upstream broker, response over-limit is
    // the copy of the Worker-side bridge.
    const upstream = await createUpstream((request) => ({
      id: request.id,
      ok: true,
      result: { ok: true, image: { base64: "B".repeat(33 * 1024 * 1024), mimeType: "image/png" } },
    }));
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);

    const oversizedRequestId = randomUUID();
    expect(
      await send(proxy.connection.socketPath, {
        id: oversizedRequestId,
        token: call.token,
        op: "list",
        padding: "x".repeat(1024 * 1024 + 1),
      }),
    ).toEqual({
      id: null,
      ok: false,
      error: "Node REPL browser broker request exceeded 1 MiB",
    });
    expect(upstream.requests).toEqual([]);

    const oversizedResponseId = randomUUID();
    expect(
      await send(proxy.connection.socketPath, {
        id: oversizedResponseId,
        token: call.token,
        op: "execute",
        browserId: "browser-1",
        browserGeneration: 1,
        command: { method: "screenshot" },
      }),
    ).toEqual({
      id: oversizedResponseId,
      ok: false,
      error: "Browser broker response exceeded the 32 MiB limit",
    });
    // Precondition: the response-over-limit request was indeed forwarded upstream.
    expect(upstream.requests).toHaveLength(1);
    expect(call.facts.browserScreenshots).toEqual([]);
  });

  it("closes the upstream connection when the Worker side disconnects first", async () => {
    // The upstream does not respond, simulating a long command in execution; after the Worker side is aborted and disconnects, the upstream must receive the disconnect (treated as a cancellation).
    const upstream = await createUpstream(() => undefined);
    cleanups.push(() => upstream.close());
    const { ledger, proxy } = await startProxy(upstream);
    const call = ledger.open(trustedMeta);

    const socket = createConnection(proxy.connection.socketPath);
    socket.on("error", () => undefined);
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write(`${JSON.stringify({ id: randomUUID(), token: call.token, op: "list" })}\n`);
    await expect.poll(() => upstream.requests.length).toBe(1);
    socket.destroy();

    await expect(upstream.closed).resolves.toBeUndefined();
  });
});
