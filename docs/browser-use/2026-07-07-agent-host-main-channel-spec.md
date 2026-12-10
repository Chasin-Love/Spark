# agent→host→main browser execution channel spec (T4)

> Status: implemented.
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`; depends on T3's `BrowserControlPort` + `interaction/browserExecute` protocol.
> Scope: connect the three-leg channel from the agent's `BrowserControlPort.execute` → Spark Protocol → host router → parentPort → main. T4 does not include main-side CDP execution (T5 provides the executor; the T4 bridge first returns a stub / forwards to an injectable main handler).

## 1. Three-leg chain

```
agent: BrowserControlPort.execute(cmd)   [ProtocolBrowserControlBroker]
  → context.requestClient("interaction/browserExecute", {requestId,sessionId,command}, resultSchema)
      │ stdio JSON-RPC 反向请求
host: sparkAgentService client.onRequest case interactionBrowserExecute
  → 校验 params → browserControlMainBridge.execute({sessionId,command}) → client.respondResult/respondError
  （纯 RPC 中继：不 emitSessionEvent、不 pending sessionEvent，区别于 permission）
      │ parentPort.postMessage(BrowserExecuteRequest{requestId,payload}) + pending map
main: desktopHostProcess child.on("message") case BrowserExecuteRequest
  → browserCommandExecutor.execute(...)  [T5 提供；T4 先接一个可注入 executor]
  → child.postMessage(BrowserExecuteResult{requestId,ok,result|error})
      │ host pending map resolve
```

## 2. Leg A：agent broker

- File: `apps/spark-cli/packages/bootstrap/src/forge-protocol/browser-control-broker.ts` (new).
  ```ts
  export function createProtocolBrowserControlBroker(
    context: SparkProtocolAgentServerContext,
  ): BrowserControlPort {
    return {
      async execute({ sessionId, command }) {
        return context.requestClient(
          sparkProtocolMethods.interactionBrowserExecute,
          { requestId: randomUUID(), sessionId, command },
          sparkBrowserExecuteResultSchema,
        );
      },
    };
  }
  ```
- Injection: in `server-operations.ts`, add to the options object of `createWorkspaceForgeApp(context, workspace, { ... })`, alongside `permissionBroker: createProtocolInteractionBroker(context)`, the line
  `browserControlPort: createProtocolBrowserControlBroker(context)`. `createWorkspaceForgeApp` already forwards `...options` to createApp (same pattern as providerRuntimeHeadersPort).

## 3. Leg B：host router + host↔main bridge

### host router（`packages/services/src/spark-agent/forgeAgentService.ts` onRequest）
- Before the trailing `respondError(-32601)`, add case `request.method === forgeProtocolMethods.interactionBrowserExecute`:
  - `forgeBrowserExecuteParamsSchema.safeParse(request.params)`; on failure `respondError(-32602)`.
  - Call `browserControlMainBridge.execute({sessionId, command})` (injected optional dependency).
  - On success `client.respondResult(request.id, result)`; on exception `client.respondError(request.id, {code:-32000,message})`.
  - Do **not** emitSessionEvent, do **not** enter the pending sessionEvent map (pure RPC relay, unlike permission's UI-blocking semantics).
  - bridge absent (non-desktop / remote control without main) → return structured `{ok:false, error:{code:"backend_unavailable"}}` (no throw, model-readable).
- `browserControlMainBridge` is injected as an optional dependency of `createForgeAgentService` (field added to `ForgeAgentServiceDeps`), passed in when the desktop host assembles.

### host↔main bridge (`packages/desktop/src/host/browserControlMainBridge.ts` new, or merged into host/index.ts)
- Modeled on `createFullFeedbackLogArchiveViaMain`: `pendingBrowserExecute = Map<requestId,{resolve,reject,timer}>`; `execute(payload)` → `parentPort.postMessage({type:HostResponseTypes.BrowserExecuteRequest, requestId, payload})` + timeout (default 30s, longer for navigate/screenshot).
- `requestId` is the pending Promise's correlation key. When the Map already holds the same ID, it must immediately return
  `duplicate_request_id` and must not overwrite; this rule is not relaxed per session/scope, because the result reply only carries the bare requestId.
- timeout, send exceptions, and result delivery may only compare-and-delete the `PendingEntry` they captured themselves, never unconditionally delete the same key.
- main replies `HostMessageTypes.BrowserExecuteResult{requestId, ok, result, error}` → the host `parentPort.on("message")` dispatches resolve/reject (merged into host/index.ts's existing message dispatch).
- `channels.ts`: add `BrowserExecuteRequest:"browser-execute-request"` to `HostResponseTypes`; add `BrowserExecuteResult:"browser-execute-result"` to `HostMessageTypes`.

## 4. Leg C: main receive (T4 placeholder, T5 implements the executor)

- In `packages/desktop/src/main/desktopHostProcess.ts`, add case `BrowserExecuteRequest` to `child.on("message")`:
  - T4: call an injected `browserCommandExecutor?.execute(sessionId, command)`; when absent return `{ok:false,error:{code:"backend_unavailable",message:"browser executor not ready"}}`.
  - `child.postMessage({type:HostMessageTypes.BrowserExecuteResult, requestId, ...})`。
  - T5 provides the real executor (WebContentsView+CDP).

## 5. Verification points (T4 unit tests, logic layer, no Electron launch)

- agent broker: fake `requestClient` (records method+params, returns a preset result) → `execute(cmd)` emits `interaction/browserExecute`, requestId exists, command is passed through, result returns unchanged.
- host router: fake client (onRequest triggered) + fake bridge → browserExecute hits bridge.execute and respondResult is called; invalid params → respondError(-32602); bridge absent → backend_unavailable.
- host↔main bridge: fake parentPort (records postMessage + manually replies result) → execute resolves; timeout → reject/structured timeout; requestId correlates correctly (two concurrent calls do not mix); concurrent duplicate
  requestIds, same scope or cross scope, both fail immediately without affecting the original entry.

## 6. Boundaries
- browser/execute does not change desktop-continuous / web-remote-replayable semantics: it is a one-shot agent→app RPC and enters no stream/snapshot. With remote control and no main, backend_unavailable.
- Single source of truth: params/result are validated with T3's shared zod schema (host router side).
