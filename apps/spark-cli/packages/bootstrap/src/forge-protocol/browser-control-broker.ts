import { randomUUID } from "node:crypto";
import type { BrowserControlPort, TraceContext } from "@spark/contracts";
import {
  sparkBrowserExecuteResultSchema,
  sparkBrowserListResultSchema,
  forgeProtocolMethods,
} from "@spark/shared";
import {
  protocolTraceFromTraceContext,
  requireSession,
  type ForgeProtocolAgentServerContext,
  type ForgeProtocolClientRequestOptions,
} from "./server-types.js";

/**
 * The broker state of one server context. The broker is constructed twice in the same context - the one for the process-level node_repl broker
 * (server.ts) and each app runtime port (server-operations.ts) - and the state must be shared.
 *
 * Bug root cause (2026-09-30): connection memory used to live in separate closures. node_repl execute was recorded on the process-level instance,
 * runtime turnEnded / closeSession walked the app instance, which had only seen commands the app instance itself sent (round-end screenshots),
 * so lifecycle reached the desktop only in rounds that happened to take a screenshot (desktop log 2026-09-30: session sess_fc6b0f61 used
 * Browser without a single turnEnded). Child-session registration is the same: the actor runtime registers on the app instance while the actor browser
 * requests arrive through the process-level instance.
 */
type BrowserRoute = Omit<ReturnType<typeof buildBrowserRequestContext>, "requestId" | "turnId">;
interface BrowserConnection {
  browserId: string;
  browserGeneration: number;
  route: BrowserRoute;
  controlScopeId?: string;
  opening?: Promise<void>;
  closing?: boolean;
}

interface ProtocolBrowserBrokerState {
  scopedBackends: Set<string>;
  connectionsBySession: Map<string, Map<string, BrowserConnection>>;
  /** A child session the client does not know (dwf / core Agent subagent) -> the client session that started it. Written only by forChildSession. */
  childSessionParents: Map<string, { parentSessionId: string }>;
  /** A child session attributed to the parent session tab (core Agent subagent, tabOwner: "parent"). */
  parentTabOwnerChildren: Set<string>;
}

const brokerStateByContext = new WeakMap<
  ForgeProtocolAgentServerContext,
  ProtocolBrowserBrokerState
>();

function brokerState(context: ForgeProtocolAgentServerContext): ProtocolBrowserBrokerState {
  let state = brokerStateByContext.get(context);
  if (!state) {
    state = {
      scopedBackends: new Set(),
      connectionsBySession: new Map(),
      childSessionParents: new Map(),
      parentTabOwnerChildren: new Set(),
    };
    brokerStateByContext.set(context, state);
  }
  return state;
}

/**
 * ProtocolBrowserControlBroker - the agent-side BrowserControlPort implementation.
 *
 * Every browser-client agent.browsers.* call turns a BrowserCommand here into
 * a Spark Protocol interaction/browserExecute reverse request, executed by the app (host -> main webview/CDP)
 * with the result returned. Injected alongside the permission broker (the createWorkspaceSparkApp options of server-operations).
 */
export function createProtocolBrowserControlBroker(
  context: ForgeProtocolAgentServerContext,
): BrowserControlPort {
  const state = brokerState(context);
  const { connectionsBySession, childSessionParents } = state;

  const rememberConnection = (
    {
      requestId: _requestId,
      turnId: _turnId,
      ...route
    }: ReturnType<typeof buildBrowserRequestContext>,
    browserId: string,
    browserGeneration: number,
  ) => {
    const connections = connectionsBySession.get(route.sessionId) ?? new Map();
    const backendKey = `${browserId}\u0000${browserGeneration}`;
    // Routing is also part of resource identity; phone/desktop and remote scopes must not overwrite each other.
    const key = JSON.stringify([
      browserId,
      browserGeneration,
      route.workspaceKey,
      route.workspaceIdentity,
      route.remoteSessionId,
      route.clientMode,
    ]);
    const existing = connections.get(key);
    const connection: BrowserConnection = existing?.controlScopeId
      ? existing
      : { browserId, browserGeneration, route };
    connections.set(key, connection);
    connectionsBySession.set(route.sessionId, connections);
    if (state.scopedBackends.has(backendKey)) connection.controlScopeId ??= randomUUID();
    if (connection.controlScopeId && !connection.opening && !connection.closing) {
      connection.opening = (async () => {
        const result = await context.requestClient(
          forgeProtocolMethods.interactionBrowserExecute,
          {
            ...route,
            requestId: randomUUID(),
            browserId,
            browserGeneration,
            controlScopeId: connection.controlScopeId,
            command: { method: "openScope" },
          },
          sparkBrowserExecuteResultSchema,
        );
        if (
          result.ok &&
          result.scope?.id === connection.controlScopeId &&
          result.scope?.state === "open"
        )
          return;
        // The record is revoked only when establishment is explicitly refused; a timeout/lost response cannot prove Main did not register.
        if (
          result.scope?.id === connection.controlScopeId &&
          result.scope?.state === "rejected" &&
          connections.get(key) === connection
        ) {
          connections.delete(key);
          if (!connections.size && connectionsBySession.get(route.sessionId) === connections)
            connectionsBySession.delete(route.sessionId);
        }
        throw new Error(result.error?.message ?? "Browser scope admission was not confirmed");
      })().catch((error) => {
        // An unknown result still carries the release duty of the original ID; a failed flight is not a permanent failure, and the next operation may retry idempotently.
        connection.opening = undefined;
        throw error;
      });
    }
    return connection;
  };

  const sendLifecycle = async (
    sessionId: string,
    turnId: string | undefined,
    command:
      | { method: "turnEnded"; turnId?: string }
      | { method: "closeSession"; closeTabs?: boolean },
  ): Promise<void> => {
    const connections = connectionsBySession.get(sessionId);
    if (!connections) return;
    const results = await Promise.allSettled(
      [...connections].map(async ([key, connection]) => {
        const { browserId, browserGeneration, route, controlScopeId } = connection;
        if (command.method === "closeSession") connection.closing = true;
        // Await the establishment result first; refuse establishing an already-deleted record, and an unknown result is handed to the owner to confirm release.
        if (connection.opening) await connection.opening.catch(() => undefined);
        if (connections.get(key) !== connection) return;
        const result = await context.requestClient(
          forgeProtocolMethods.interactionBrowserExecute,
          {
            ...route,
            requestId: randomUUID(),
            ...(turnId ? { turnId } : {}),
            browserId,
            browserGeneration,
            ...(controlScopeId ? { controlScopeId } : {}),
            command:
              controlScopeId && command.method === "closeSession"
                ? { method: "releaseScope", closeTabs: command.closeTabs }
                : command,
          },
          sparkBrowserExecuteResultSchema,
        );
        if (!result.ok)
          throw new Error(result.error?.message ?? "Browser lifecycle request failed");
        if (
          controlScopeId &&
          command.method === "closeSession" &&
          (result.scope?.id !== controlScopeId ||
            !["released", "absent"].includes(result.scope.state))
        ) {
          throw new Error("Browser scope release was not confirmed by owner");
        }
        // allSettled must neither swallow failures nor let an old close callback delete a control resource registered later.
        if (command.method === "closeSession" && connections.get(key) === connection) {
          connections.delete(key);
        }
      }),
    );
    if (connections.size === 0 && connectionsBySession.get(sessionId) === connections) {
      connectionsBySession.delete(sessionId);
    }
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length) throw new AggregateError(errors, "Browser lifecycle cleanup failed");
  };

  const port: BrowserControlPort = {
    async list({ sessionId, turnId, traceContext, signal }) {
      const result = await context.requestClient(
        forgeProtocolMethods.interactionBrowserList,
        buildBrowserRequestContext(context, state, { sessionId, turnId, traceContext }),
        sparkBrowserListResultSchema,
        buildRequestOptions(traceContext, signal),
      );
      for (const browser of result.browsers) {
        if (browser.metadata?.controlScopes === "1")
          state.scopedBackends.add(`${browser.id}\u0000${browser.generation}`);
      }
      return result.browsers;
    },

    async execute({
      browserId,
      browserGeneration,
      sessionId,
      turnId,
      command,
      traceContext,
      signal,
    }) {
      const requestContext = buildBrowserRequestContext(context, state, {
        sessionId,
        turnId,
        traceContext,
      });
      // Session validation before connection recording: a refused request (unregistered / closed child session) must leave no entry in shared state.
      // The connection is recorded under the actually dispatched tab attribution: a subagent sharing the parent session tab has its connection wound up by the parent lifecycle.
      const connection = rememberConnection(requestContext, browserId, browserGeneration);
      if (connection.closing) throw new Error("Browser control scope is closing");
      if (connection.opening) await connection.opening;
      if (connection.closing) throw new Error("Browser control scope is closing");
      const scopeContext = connection.controlScopeId
        ? { controlScopeId: connection.controlScopeId }
        : {};
      const cancelBackendRequest = () => {
        // Cancelling only the agent-side requestClient would let the host/main CDP action keep executing.
        // Here an internal cancelRequest is sent with the same backend/generation, and main interrupts the waiter by the original requestId;
        // when an already-dispatched action cannot prove itself side-effect-free, the manager returns the uncertain flag.
        void context
          .requestClient(
            forgeProtocolMethods.interactionBrowserExecute,
            {
              // Cancellation belongs to an admitted request; even with runtime stopping, a desktop action must remain cancellable.
              ...requestContext,
              ...scopeContext,
              requestId: randomUUID(),
              browserId,
              browserGeneration,
              command: { method: "cancelRequest", requestId: requestContext.requestId },
            },
            sparkBrowserExecuteResultSchema,
            buildRequestOptions(traceContext, undefined),
          )
          .catch(() => undefined);
      };
      if (signal?.aborted) cancelBackendRequest();
      else signal?.addEventListener("abort", cancelBackendRequest, { once: true });
      try {
        return await context.requestClient(
          forgeProtocolMethods.interactionBrowserExecute,
          {
            ...requestContext,
            ...scopeContext,
            browserId,
            browserGeneration,
            command,
          },
          sparkBrowserExecuteResultSchema,
          buildRequestOptions(traceContext, signal),
        );
      } finally {
        signal?.removeEventListener("abort", cancelBackendRequest);
      }
    },

    async turnEnded({ sessionId, turnId }) {
      await sendLifecycle(sessionId, turnId, { method: "turnEnded", turnId });
    },

    async closeSession({ sessionId, turnId }) {
      await sendLifecycle(sessionId, turnId, { method: "closeSession" });
    },

    forChildSession({ childSessionId, parentSessionId, tabOwner = "child" }) {
      const binding = { parentSessionId };
      childSessionParents.set(childSessionId, binding);
      const release = () => {
        if (childSessionParents.get(childSessionId) !== binding) return;
        childSessionParents.delete(childSessionId);
        state.parentTabOwnerChildren.delete(childSessionId);
      };
      if (tabOwner === "parent") {
        state.parentTabOwnerChildren.add(childSessionId);
        // A tab belongs to the current conversation: neither a subagent round end nor a run end may end / close a tab for the parent session,
        // which would release the tab the user is watching. Wind-up is the parent session own turnEnded / closeSession job.
        return {
          list: port.list,
          execute: port.execute,
          async turnEnded() {},
          async closeSession() {
            release();
          },
        };
      }
      state.parentTabOwnerChildren.delete(childSessionId);
      return {
        list: port.list,
        execute: port.execute,
        turnEnded: port.turnEnded,
        async closeSession({ sessionId, turnId }) {
          if (childSessionParents.get(childSessionId) !== binding) return;
          // A standalone child session temporary tab is closed; on failure, resource and binding are kept for the owner final wind-up retry.
          await sendLifecycle(sessionId, turnId, { method: "closeSession", closeTabs: true });
          release();
        },
      };
    },
  };
  return port;
}

function buildBrowserRequestContext(
  context: ForgeProtocolAgentServerContext,
  state: ProtocolBrowserBrokerState,
  input: {
    sessionId: string;
    turnId?: string;
    traceContext?: TraceContext;
  },
) {
  // A child session workspace / clientMode comes from the client session that started it; the dispatched sessionId is the desktop browser-scope
  // tab attribution, not the routing identity (docs/forge-protocol-model-backed-control-requests.md contract 4): a dwf subagent uses
  // its own child-session one, a core Agent subagent the parent session one. With no registration, look up by the original id; not found means refuse.
  const parentSessionId = state.childSessionParents.get(input.sessionId)?.parentSessionId;
  const record = requireSession(context, parentSessionId ?? input.sessionId);
  const workspaceIdentity = record.workspace.workspaceIdentity?.trim() || undefined;
  const remoteSessionId = record.workspace.remoteSessionId?.trim() || undefined;
  const workspacePath = record.workspace.workspacePath;

  return {
    requestId: randomUUID(),
    // A core Agent subagent shares the parent session tab: the desktop decides tab attribution and panel expansion by sessionId,
    // the child-session id is unknown to the desktop, and a tab opened with it neither expands the panel nor appears in any conversation.
    sessionId:
      parentSessionId !== undefined && state.parentTabOwnerChildren.has(input.sessionId)
        ? parentSessionId
        : input.sessionId,
    ...((input.turnId ?? input.traceContext?.turnId)
      ? { turnId: String(input.turnId ?? input.traceContext?.turnId) }
      : {}),
    // workspacePath can be identical across different remote workspaces; the isolation key must prefer
    // workspaceIdentity, avoiding browser backend/tab ownership cross-wiring across workspaces.
    workspaceKey: workspaceIdentity ?? workspacePath,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
    clientMode: record.deliveryKind ?? "desktop-continuous",
    sessionContext: "live" as const,
  };
}

function buildRequestOptions(
  traceContext: TraceContext | undefined,
  signal: AbortSignal | undefined,
): ForgeProtocolClientRequestOptions {
  return {
    ...(signal ? { signal } : {}),
    ...(traceContext ? { trace: protocolTraceFromTraceContext(traceContext) } : {}),
  };
}
