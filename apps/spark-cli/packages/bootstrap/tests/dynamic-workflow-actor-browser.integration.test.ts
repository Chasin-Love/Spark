// ============================================================
// dwf subagent Browser Use: one end-to-end cell with real createSparkApp + real run service;
// ============================================================
// contract in apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Subagent sessions" and
// docs/forge-protocol-model-backed-control-requests.md contract 4.
//
// Bug root cause (2026-09-30, run dwfrun-becabf58): the actor `mcp__node_repl__js` arrived at the protocol broker with its own
// `sess_dwf-…`; `requireSession` recognizes only client sessions, and every `agent.browsers.*` failed with
// `Session is not active`. Unit tests pinned each seam; this cell pins the assembly: create-app hands the parent session port to the
// actor factory, and run dispose truly closes the actor Browser session.
//
// In production the node_repl MCP process hands the actor session_id verbatim to the process-level broker instance via the broker socket
// (`server.browserControlPort` of forge-protocol-entrypoint.ts); here the actor canned model directly calls
// the second broker instance on the same context to stand in for that hop - the socket only validates tokens and forwards, never touching sessions.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import { ESCALATE_TOOL_NAME, type ModelRequest, type ModelResult } from "@spark/contracts";
import { saveSavedWorkflow } from "@spark/core";
import { createProtocolBrowserControlBroker } from "../src/forge-protocol/browser-control-broker.js";
import type { ForgeProtocolAgentServerContext } from "../src/forge-protocol/server-types.js";
import { createRegistryBackedTestApp as createSparkApp } from "./helpers/registry-backed-test-app.js";

const WORKFLOW_NAME = "browse";
const ACTOR_SESSION_PREFIX = "sess_dwf-";
const IAB_BROWSER_ID = "iab:test";
const IAB_GENERATION = 7;
const SETTLE_TIMEOUT_MS = 20_000;

interface DesktopCall {
  method: string;
  sessionId: string;
  workspaceKey: string;
  workspacePath: string;
  command?: Record<string, unknown>;
  controlScopeId?: string;
}

function textResult(text: string): ModelResult {
  return {
    finishReason: "stop",
    text,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  } as unknown as ModelResult;
}

function isActorRequest(request: ModelRequest): boolean {
  // Every dwf subagent registers escalate (the port is always injected); the main session does not.
  return (request.tools ?? []).some((tool) => tool.name === ESCALATE_TOOL_NAME);
}

describe("dwf 子代理的 Browser Use（真 app 装配）", () => {
  let root: string;
  let sessionStore: Awaited<ReturnType<typeof createSqliteSessionStore>>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "forge-dwf-actor-browser-"));
    sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
  });

  afterEach(async () => {
    sessionStore.close();
    await rm(root, { force: true, recursive: true });
  });

  it("actor 的浏览器请求以自己的 sessionId、父会话的 workspace 到达桌面；run 结束连 tab 一起关", async () => {
    const desktopCalls: DesktopCall[] = [];
    // The fake desktop: only records interaction/browserList / browserExecute params and answers success.
    const requestClient = vi.fn(async (method: string, params: unknown) => {
      const p = params as Omit<DesktopCall, "method">;
      desktopCalls.push({
        method,
        sessionId: p.sessionId,
        workspaceKey: p.workspaceKey,
        workspacePath: p.workspacePath,
        ...(p.command === undefined ? {} : { command: p.command }),
      });
      if (method.endsWith("browserList"))
        return {
          browsers: [
            {
              id: IAB_BROWSER_ID,
              generation: IAB_GENERATION,
              type: "iab",
              name: "Browser",
              capabilities: { browser: [], tab: [] },
              metadata: { controlScopes: "1" },
            },
          ],
        };
      return {
        ok: true,
        elapsedMs: 0,
        ...(p.command?.method === "openScope"
          ? { scope: { id: p.controlScopeId, state: "open" } }
          : {}),
        ...(p.command?.method === "releaseScope"
          ? { scope: { id: p.controlScopeId, state: "released" } }
          : {}),
      };
    });
    const sessions = new Map<string, unknown>();
    const context = {
      requestClient,
      sessions,
    } as unknown as ForgeProtocolAgentServerContext;
    // Two instances on one context: the app runtime port (handed to createSparkApp), and the process-level node_repl broker one.
    const appPort = createProtocolBrowserControlBroker(context);
    const nodeReplPort = createProtocolBrowserControlBroker(context);

    let actorSessionId: string | undefined;
    let actorBrowserResult: unknown;
    saveSavedWorkflow({
      cwd: root,
      name: WORKFLOW_NAME,
      scope: "project",
      script: 'await agent("browser-user").ask("Open example.com in the browser.");\nreturn 1;',
      meta: { description: "open a page" },
    });

    const app = await createSparkApp({
      env: {},
      browserControlPort: appPort,
      modelExecutor: {
        async generateText(request) {
          if (!isActorRequest(request)) return textResult("ok");
          if (actorSessionId === undefined) {
            const listed = await sessionStore.listSessions();
            actorSessionId = listed.find((session) =>
              String(session.id).startsWith(ACTOR_SESSION_PREFIX),
            )?.id;
            // The node_repl hop: the actor own session_id enters the process-level instance.
            await nodeReplPort.list({ sessionId: String(actorSessionId) });
            actorBrowserResult = await nodeReplPort.execute({
              browserId: IAB_BROWSER_ID,
              browserGeneration: IAB_GENERATION,
              sessionId: String(actorSessionId),
              command: { method: "newTab" },
            });
          }
          return textResult("opened example.com");
        },
      },
      runtimeConfig: { workingDirectory: root, dynamicWorkflowEnabled: true },
      sessionStore,
      skipUserConfig: true,
    });
    try {
      // The protocol server knows only this one session (the one the desktop created).
      sessions.set(app.sessionId, {
        deliveryKind: "desktop-continuous",
        workspace: { workspaceKey: root, workspacePath: root },
      });

      const started = await app.startSavedWorkflow?.({ name: WORKFLOW_NAME, scope: "project" });
      expect(started).toMatchObject({ ok: true });

      await vi.waitFor(
        () => {
          expect(desktopCalls.some((call) => call.command?.method === "releaseScope")).toBe(true);
        },
        { timeout: SETTLE_TIMEOUT_MS, interval: 50 },
      );

      expect(actorSessionId).toMatch(new RegExp(`^${ACTOR_SESSION_PREFIX}`));
      expect(actorBrowserResult).toMatchObject({ ok: true });
      expect(
        desktopCalls
          .filter((call) => call.command)
          .map((call) => ({ method: call.command?.method, sessionId: call.sessionId })),
      ).toEqual([
        { method: "openScope", sessionId: actorSessionId },
        { method: "newTab", sessionId: actorSessionId },
        { method: "turnEnded", sessionId: actorSessionId },
        { method: "releaseScope", sessionId: actorSessionId },
      ]);
      // Tab attribution is the actor own session; workspace is the parent session one.
      expect(desktopCalls.every((call) => call.workspaceKey === root)).toBe(true);
      expect(desktopCalls.every((call) => call.workspacePath === root)).toBe(true);
      expect(desktopCalls.at(-1)?.command).toEqual({ method: "releaseScope", closeTabs: true });
      // After dispose the registration is revoked: a late actor request is refused like a never-registered one.
      await expect(nodeReplPort.list({ sessionId: String(actorSessionId) })).rejects.toThrow(
        `Session is not active: ${actorSessionId}`,
      );
    } finally {
      await app.close();
    }
  }, 30_000);
});
