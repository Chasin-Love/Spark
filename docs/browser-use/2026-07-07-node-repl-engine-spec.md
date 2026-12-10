# NodeReplSession engine spec (T1, shared infrastructure)

> Status: implemented.
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`.
> Scope: a **persistent JS execution engine** inside the agent process, fully decoupled from the browser (usable without one). This document defines node_repl's execution semantics.

## 1. Scope and placement

- File: `apps/spark-cli/packages/core/src/repl/node-repl-session.ts` (new).
- Pure engine, no tool definitions (tools are T2). Covered by minimal unit tests (`packages/core/tests/node-repl-session.test.ts`).
- One `NodeReplSession` instance per spark session; managed by T2's handler with a `Map<sessionId, NodeReplSession>` (tied to the agent runtime lifecycle).

## 2. Execution semantics

- **Persistent context**: `node:vm`'s `vm.createContext(replGlobals)`. The replGlobals object is the `globalThis` the model sees, held for the session's lifetime.
- **Cross-call state**: `globalThis.x = ...` or properties on `replGlobals` persist across `run()` calls; top-level `let/const/function` do **not** persist (each vm runInContext is an independent script scope, so the model must attach to globalThis for persistence).
- **Top-level await**: wrap user code as `(async () => { <code> })()`; `vm.runInContext` returns that promise, which is awaited.
- **Dynamic module loading**: the engine still injects `importModule(specifier)` underneath (pass-through to host `import()`); since 2026-07-13 the executor rewrites standard `await import(...)` in user code to that loader based on AST, so skills and the model contract uniformly use standard `await import(...)` with no private helper exposed.
- **Module directories**: `addModuleDir(dir)` appends to the list; relative specifiers resolve against the registered directories.

## 3. Interface draft

```ts
export interface NodeReplWriteSink {
  write(text: string): void;
}

export interface NodeReplRunResult {
  /** 表达式/最后值的字符串化（可能为 undefined）。 */
  result?: string;
  /** 本次 run 期间 nodeRepl.write + console 收集的输出。 */
  logs: string;
  /** 抛错时的结构化错误（不崩进程）。 */
  error?: { name: string; message: string; stack?: string };
}

export interface NodeReplSessionOptions {
  /** 注入到 REPL globals 的额外全局（如 browser execute 桥、agent 对象）。 */
  injectedGlobals?: Record<string, unknown>;
  /** 模块解析基准目录（js_add_node_module_dir 累加）。 */
  moduleDirs?: string[];
}

export class NodeReplSession {
  constructor(options?: NodeReplSessionOptions);
  /** 执行一段代码；signal 支持取消（超时/停止）。 */
  run(code: string, options?: { signal?: AbortSignal }): Promise<NodeReplRunResult>;
  /** 丢弃并重建 context，清空所有跨调用状态。 */
  reset(): void;
  /** 追加模块解析目录。 */
  addModuleDir(dir: string): void;
  /** 释放资源。 */
  dispose(): void;
}
```

## 4. REPL built-in globals

The vm context only isolates global state per call; it is not a security sandbox: a cell has the same privileges as the agent and can load any Node module.

REPL globals injected into the vm context: `console` (tee'd to the sink), `process`, `Buffer`, `URL`, `URLSearchParams`, `TextEncoder`/`TextDecoder`, `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval`/`queueMicrotask`, `structuredClone`, `require` (host createRequire), `nodeRepl: { write }` (sink), and `injectedGlobals` (including browser `execute` and the `agent` skeleton). The `globalThis` self-reference points at these REPL globals.

## 5. Output and errors

- **logs**: within a run, `nodeRepl.write(...)` and `console.log/info/warn/error` append to a buffer, returned as `logs` when the run ends. Empty means an empty string.
- **result**: if the run's return value (the async IIFE's resolved value) is not undefined, it is safely stringified (JSON first, circular references/functions fall back to `String()`).
- **error**: a run that throws (including rejects) → caught by try/catch → returned structured as `{name,message,stack}`, **never thrown out of the engine** (keeping the agent process alive).
- **AbortSignal**: on signal abort, best-effort interruption (vm has no forced interrupt; it relies on convention + timeout: `run` races the signal's abort promise, and after abort returns `error:{name:"AbortError"}`). Note a vm infinite loop cannot truly be interrupted: mitigated by the T2 tool layer's timeout plus documentation constraints; this engine only guarantees the result is not adopted after abort.

## 6. Verification points (T1 unit tests, pure, no browser)

- After `globalThis.x=1`, the next run reads `x===1` (cross-call persistence).
- After `reset()`, `x` is gone.
- Top-level await: `return await Promise.resolve(42)` → result "42".
- `nodeRepl.write("hi")` → logs contain "hi"; `console.log("yo")` → logs contain "yo".
- Throw: `throw new Error("boom")` → error.message "boom", not thrown out.
- Dynamic import: `const m = await import("node:path"); return m.sep` → result is fine.
- injectedGlobals: inject `{ping:()=>"pong"}`, run `return ping()` → "pong".
- addModuleDir accumulates, dispose is idempotent.
