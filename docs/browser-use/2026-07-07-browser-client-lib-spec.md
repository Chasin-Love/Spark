# browser-client library + node_repl injection spec (T6, P0 acceptance)

> Status: implemented.
> 2026-07-13 boundary update: the object-graph implementation keeps reusing core, but "auto-inject at session creation" has been superseded by
> the explicit bootstrap of plugin `scripts/browser-client.mjs` from `2026-07-13-node-repl-mcp-runtime-spec.md`;
> the injection section below only records the historical T6 route.
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`; depends on T1-T5 all being in place.
> Scope: implement the `agent.browsers.*` object graph (the browser-client library) + inject it into node_repl (bridging to T3's `BrowserControlPort`). P0 acceptance: agent writes JS → controls the main WebContentsView → a screenshot comes back.

## 1. Placement

- `apps/spark-cli/packages/core/src/browser-client/index.ts` (new): `setupBrowserRuntime` + the `agent.browsers` object graph.
- `apps/spark-cli/packages/core/src/browser-client/facade.ts` (new): `BrowsersFacade`/`Browser`/`Tab` classes, turning method calls into `BrowserCommand` → `execute(cmd)`.
- Change `packages/core/src/tool/handlers/node-repl.ts`: `getSession` builds the injected globals with `context.browserControlPort`.

## 2. Object graph (P0 core subset)

```ts
// browser-client/index.ts
export function setupBrowserRuntime(opts: {
  globals: Record<string, unknown>;
  execute: (command: BrowserCommand) => Promise<BrowserCommandResult>;
}): void {
  const agent = (opts.globals.agent ??= {}) as { browsers?: BrowsersFacade };
  agent.browsers = new BrowsersFacade(opts.execute);
}
```
```ts
// facade.ts
class BrowsersFacade {
  constructor(private execute: ExecuteFn) {}
  async open(url?: string): Promise<Browser>;   // if url, navigate first
  get default(): Browser;                        // returns the current one (single tab in P0)
}
class Browser {
  async navigate(url): Promise<BrowserCommandResult>;  // {method:"navigate",url}
  async getState(): Promise<BrowserCommandResult>;
  async screenshot(): Promise<BrowserCommandResult>;   // {method:"screenshot"} → {image:{base64}}
  // kept as P0 skeleton, throws NotImplemented:
  async snapshot(): Promise<never>;   // T8
  async click(): Promise<never>;
  async type(): Promise<never>;
  get playwright(): never;  // getter throws (structure placeholder first, escape hatch T10)
  get cua(): never;
  get dom_cua(): never;
}
```
- Each method: builds a `BrowserCommand` → `await execute(cmd)` → returns a `BrowserCommandResult` (no throw on `ok:false`, letting the model read the error; only the unimplemented snapshot/click/... throw NotImplemented, making unsupported methods fail loudly).
- The library is pure TS, with all external effects going through the injected `execute` (the I/O boundary converges).

## 3. node_repl injection bridge

- When `getSession(context)` builds a session: if `context.browserControlPort` exists, inject globals:
  ```ts
  const execute = (command) => context.browserControlPort!.execute({ sessionId: context.sessionId, command });
  const globals = {};
  setupBrowserRuntime({ globals, execute });   // globals.agent.browsers in place
  new NodeReplSession({ injectedGlobals: { agent: globals.agent, setupBrowserRuntime } });
  ```
  so `agent.browsers` is **usable out of the box** in the REPL (no manual import by the model). `setupBrowserRuntime` is also injected (for advanced usage and the explicit-init form in the bootstrap docs).
- With `browserControlPort` absent (pure CLI/remote control): do not inject `agent.browsers`; in the REPL `agent` has no browsers, and a model call gets undefined (or inject a stub that throws "browser unavailable") — P0 injects the throwing stub, which is friendlier.
- **Note**: the port comes from the first call's context; later calls in the same session reuse the built session (the port does not change, safe).

## 4. P0 acceptance (end to end, real machine)

With `SPARK_BROWSER_USE=1` (or temporarily enabling includeNodeRepl + browserControlPort unconditionally in the desktop assembly), start desktop → in the agent session the model:
```js
const b = await agent.browsers.open("https://example.com");
nodeRepl.write(JSON.stringify(await b.getState()));
const shot = await b.screenshot();
nodeRepl.write("shot bytes: " + (shot.image ? shot.image.base64.length : "none"));
```
Assert: the main log shows WebContentsView creation + CDP attach + Page.captureScreenshot; the REPL returns non-empty base64; getState.url === example.com.

## 5. Switches (P0 minimal)

- The node_repl tool needs `includeNodeRepl:true` (T2's opt-in). The desktop assembly passes true (unconditional for P0, wired to a settings switch later).
- `browserControlPort` is already injected on the desktop path (T3/T4).
- Pure CLI: includeNodeRepl may be on (useful for a pure REPL), browserControlPort is not injected → agent.browsers reports unavailable.

## 6. Verification points (T6 unit tests)

- `BrowsersFacade`/`Browser`: a fake execute (recording commands) → `open(url)` sends navigate, `screenshot()` sends screenshot, `getState()` sends getState; the command structure is correct.
- Unimplemented methods (snapshot/click/playwright getter) throw NotImplemented.
- node_repl injection: give the handler a context with a fake `browserControlPort` → in the REPL `return typeof agent.browsers.open` ("function"); `await agent.browsers.open("https://x")` triggers port.execute (the fake port returns a preset result) → the REPL gets the result.
- A context without a port → calling agent.browsers in the REPL reports browser unavailable.
