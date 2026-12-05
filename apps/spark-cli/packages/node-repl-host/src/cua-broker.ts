import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ComputerUseRuntime,
  ComputerUseRuntimeContext,
} from "@spark/cua";
import type { Logger } from "@spark/contracts";
import type { NodeReplCuaAppIdentity, NodeReplRequestMeta } from "@spark/core/repl";
import { CUA_APP_ASSOCIATIONS_META_KEY } from "@spark/cua/host-display-contract";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { NodeReplCallLedger } from "./call-ledger/contract.js";
import { CUA_UNAVAILABLE_IN_SUBAGENT_MESSAGE } from "./cua-bridge.js";

const MAX_REQUEST_BYTES = 1024 * 1024;

export interface NodeReplCuaBroker {
  /** Address only; the token is issued per call by the ledger (20-node-repl-call-ledger.md, ledger and token). */
  connection: { socketPath: string };
  ready: Promise<void>;
  close(): Promise<void>;
}

export function createNodeReplCuaBroker(input: {
  runtime: ComputerUseRuntime;
  ledger: NodeReplCallLedger;
  logger?: Logger;
  platform?: NodeJS.Platform | string;
}): NodeReplCuaBroker {
  const socketPath =
    input.platform === "win32"
      ? `\\\\.\\pipe\\zcode-node-repl-cua-${randomUUID()}`
      : join(tmpdir(), `znrc-${randomUUID()}.sock`);
  const server = createServer((socket) => {
    void handleSocket(socket, input.runtime, input.ledger).catch((error) => {
      input.logger?.warn("Node REPL CUA broker request failed", {
        event: "node_repl.cua_broker.request.failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  server.on("error", (error) => {
    input.logger?.error("Node REPL CUA broker failed", error, {
      event: "node_repl.cua_broker.failed",
    });
  });
  server.listen(socketPath);
  server.unref();
  const ready = new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    connection: { socketPath },
    ready,
    close: async () => {
      await ready.catch(() => undefined);
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
      if (input.platform !== "win32") await rm(socketPath, { force: true });
    },
  };
}

async function handleSocket(
  socket: Socket,
  runtime: ComputerUseRuntime,
  ledger: NodeReplCallLedger,
): Promise<void> {
  const abortController = new AbortController();
  let completed = false;
  let requestId: string | undefined;
  socket.on("error", () => {
    if (!completed) abortController.abort();
  });
  socket.once("close", () => {
    if (!completed) abortController.abort();
  });
  try {
    const raw = await readLine(socket, abortController.signal);
    const payload = JSON.parse(raw) as {
      id?: unknown;
      token?: unknown;
      method?: unknown;
      input?: unknown;
      context?: unknown;
    };
    // Only the token of this call is accepted; session info is built from the request-context of core in the ledger entry; the
    // context sent by the Worker is not trusted. Reason for the fix (MR !3207 review CR-01): the whole process used to share one token and trust the
    // context in the request directly, so a cell bypassing the bridge could impersonate another session, or impersonate the main session inside a subagent.
    const entry = ledger.resolve(payload.token);
    if (!entry) throw new Error("Computer Use broker request is not authorized");
    // The session capability tag computer_use is recorded per real attempt: recorded before request validation and the subagent check; broker-side rejections and
    // runtime failures all count (session-features-header.md, the supplementary rules for BUA/CUA tags).
    entry.facts.computerUse = true;
    if (typeof payload.id !== "string" || typeof payload.method !== "string") {
      throw new Error("Computer Use broker request is invalid");
    }
    requestId = payload.id;
    const context = parseContext(requestContext(entry.requestMeta));
    // The Worker-side bridge rejects subagents first; here requests bypassing the bridge are caught.
    if (context.runtimeScope === "subagent") throw new Error(CUA_UNAVAILABLE_IN_SUBAGENT_MESSAGE);
    const result = await runtime.execute({
      // Here the capability method is adapted to the internal handler of the staging runtime;
      // the outer SDK/bridge no longer constructs or calls the MCP tool envelope.
      toolName: payload.method as never,
      arguments: payload.input,
      context,
      signal: abortController.signal,
    });
    // The target app identity is taken here: the runtime result is outside the Worker, out of cell reach. Waiting until the result goes through the Worker
    // `projectToHost` -> `nodeRepl.emitStructuredResult` would already put it on a cell-writable channel.
    const app = readPrimaryAppIdentity(result);
    if (app) entry.facts.cuaApps.push(app);
    completed = true;
    if (socket.writable) socket.end(`${JSON.stringify({ id: payload.id, ok: true, result })}\n`);
  } catch (error) {
    completed = true;
    if (socket.writable) {
      socket.end(`${JSON.stringify({ id: requestId ?? null, ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
    }
  }
}

/**
 * Takes the single target app out of the producer app-associations metadata.
 *
 * Only reads `primary`: `list_apps` uses the `items` mode (associated by result index; no per-item list card under node_repl),
 * `request_access` / `stop_computer_control` declare `none`; none of the three should override the identity already
 * established by earlier actions in the same cell. The producer-supplied inline icon PNG is deliberately not taken: the session protocol carries no icon bytes; the UI
 * derives a locator from appKey and hands it to the platform service for resolution.
 */
function readPrimaryAppIdentity(result: CallToolResult): NodeReplCuaAppIdentity | undefined {
  const meta = result._meta;
  if (!meta || typeof meta !== "object") return undefined;
  const associations = (meta as Record<string, unknown>)[CUA_APP_ASSOCIATIONS_META_KEY];
  if (!associations || typeof associations !== "object" || Array.isArray(associations)) {
    return undefined;
  }
  const primary = (associations as { primary?: unknown }).primary;
  if (!primary || typeof primary !== "object" || Array.isArray(primary)) return undefined;
  const { appKey, displayName } = primary as { appKey?: unknown; displayName?: unknown };
  if (typeof appKey !== "string" || !appKey.trim()) return undefined;
  return {
    appKey: appKey.trim(),
    ...(typeof displayName === "string" && displayName.trim()
      ? { displayName: displayName.trim() }
      : {}),
  };
}

/** Construction rules moved verbatim from the original Worker-side bridge; the error copy for missing fields is unchanged. */
function requestContext(meta: Readonly<NodeReplRequestMeta>): Record<string, unknown> {
  const stringMeta = (key: string): string | undefined => {
    const value = meta[key];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  const sessionId = stringMeta("session_id");
  if (!sessionId) throw new Error("node_repl CUA request is missing session_id metadata");
  const workspacePath = stringMeta("workspace_path");
  const workspaceIdentity = stringMeta("workspace_identity");
  const workspaceKey = stringMeta("workspace_key") ?? workspaceIdentity ?? workspacePath;
  if (!workspaceKey) throw new Error("node_repl CUA request is missing workspaceKey metadata");
  const clientMode = stringMeta("client_mode") ?? "desktop-continuous";
  const deliveryKind = stringMeta("delivery_kind") ?? clientMode;
  // badge text (spec section 4.8): the title of the node_repl cell (required by the js contract, already put into callMeta by the host).
  // One code block, one title - all CUA actions within a cell share it; the text only changes with the cell.
  const actionTitle = stringMeta("title");
  return {
    runtimeScope: meta.runtime_scope === "subagent" ? "subagent" : "main",
    sessionId,
    ...(actionTitle ? { actionTitle } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    workspaceKey,
    ...(stringMeta("remote_session_id")
      ? { remoteSessionId: stringMeta("remote_session_id") }
      : {}),
    ...(stringMeta("turn_id") ? { turnId: stringMeta("turn_id") } : {}),
    clientMode,
    deliveryKind,
    ...(stringMeta("trace_id")
      ? {
          trace: {
            traceId: stringMeta("trace_id"),
            ...(stringMeta("span_id") ? { spanId: stringMeta("span_id") } : {}),
            ...(stringMeta("parent_span_id")
              ? { parentSpanId: stringMeta("parent_span_id") }
              : {}),
          },
        }
      : {}),
  };
}

function parseContext(value: unknown): ComputerUseRuntimeContext {
  if (!value || typeof value !== "object") throw new Error("Computer Use request context is missing");
  const context = value as Record<string, unknown>;
  if (typeof context.sessionId !== "string" || !context.sessionId.trim()) {
    throw new Error("Computer Use request context is missing sessionId");
  }
  const workspacePath = typeof context.workspacePath === "string" ? context.workspacePath.trim() : "";
  const workspaceIdentity =
    typeof context.workspaceIdentity === "string" ? context.workspaceIdentity.trim() : "";
  const workspaceKey =
    (typeof context.workspaceKey === "string" ? context.workspaceKey.trim() : "") ||
    workspaceIdentity ||
    workspacePath;
  if (!workspaceKey) throw new Error("Computer Use request context is missing workspaceKey");
  return {
    sessionId: context.sessionId,
    runtimeScope: context.runtimeScope === "subagent" ? "subagent" : "main",
    workspaceKey,
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(typeof context.remoteSessionId === "string" ? { remoteSessionId: context.remoteSessionId } : {}),
    ...(typeof context.turnId === "string" ? { turnId: context.turnId } : {}),
    // badge text (spec section 4.8): node_repl cell title. The whitelist reshaping dropped it earlier,
    // breaking actionTitle at the cua-broker socket hop - the badge never appeared (real device, 2026-10-25).
    ...(typeof context.actionTitle === "string" && context.actionTitle.trim()
      ? { actionTitle: context.actionTitle.trim().slice(0, 120) }
      : {}),
    ...(context.clientMode === "web-remote-replayable" || context.clientMode === "desktop-continuous"
      ? { clientMode: context.clientMode }
      : {}),
    ...(context.deliveryKind === "web-remote-replayable" || context.deliveryKind === "desktop-continuous"
      ? { deliveryKind: context.deliveryKind }
      : {}),
    ...(context.trace && typeof context.trace === "object" ? { trace: context.trace as ComputerUseRuntimeContext["trace"] } : {}),
  };
}

async function readLine(socket: Socket, signal: AbortSignal): Promise<string> {
  return await new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer) > MAX_REQUEST_BYTES) {
        cleanup();
        reject(new Error("Computer Use broker request exceeded 1 MiB"));
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      cleanup();
      resolve(buffer.slice(0, newline));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("aborted", "AbortError"));
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    socket.on("data", onData);
    socket.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
