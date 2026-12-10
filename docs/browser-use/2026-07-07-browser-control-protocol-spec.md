# Browser command contract + BrowserControlPort + protocol method spec (T3)

> Status: implemented.
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`.
> Scope: defines the `BrowserCommand` contract shared across agent/protocol/main, the agent-side `BrowserControlPort` port, and the Spark Protocol `interaction/browserExecute` method. Pure contract layer, no implementation (broker/bridge/CDP land in T4/T5).

## 1. Key fact: @spark/shared as the single source

`apps/spark-cli` lives in the **root pnpm-workspace**, and the agent bootstrap's `@spark/shared` resolves to the **root `packages/shared`** (the same package as the app). So `BrowserCommand` and the protocol methods are defined once in `packages/shared`, shared by agent and app, with no contract drift by construction.

## 2. BrowserCommand contract (migrated and reused)

- Location: `packages/shared/src/browser-use/commands.ts` (migrating the `browserCommandSchema` discriminated union from the old branch `feat/in-app-browser-use`).
- P0 core subset: `navigate/back/forward/reload/snapshot/click/type/screenshot/getState` (the old fill/press/scroll/waitFor/capabilities migrate along and stay; P0 implements only the core subset in main, other executors return unsupported).
- Also migrate `snapshot.ts` (the `BrowserSnapshot`/element ref structure for CDP AX tree output) and the result type `BrowserCommandResult`.
- `packages/shared/src/index.ts` exports `browser-use/*`.

## 3. Protocol method interaction/browserExecute

`packages/shared/src/forge-protocol/index.ts`：
- `forgeProtocolMethods` gains `interactionBrowserExecute: "interaction/browserExecute"` (under interaction/, an agent→app reverse request, not a session method).
- New schema (paired + type):
  ```ts
  sparkBrowserExecuteParamsSchema = z.object({
    requestId: nonEmptyString,       // correlation
    sessionId: nonEmptyString,       // spark session
    turnId: nonEmptyString.optional(),
    command: sparkBrowserCommandSchema,   // reuse the browser-use/commands discriminated union (redeclared inside protocol or imported)
  }).strict();
  sparkBrowserExecuteResultSchema = z.object({
    ok: z.boolean(),
    state: z.unknown().optional(),        // BrowserPageState
    snapshot: z.unknown().optional(),
    image: z.object({ base64: z.string(), mimeType: z.literal("image/png") }).strict().optional(),
    error: z.object({ code: z.string(), message: z.string() }).strict().optional(),
    elapsedMs: z.number().nonnegative(),
  }).strict();
  ```
  Note: the protocol file has historically been schema self-contained: `forgeBrowserCommandSchema` is defined directly here (isomorphic to browser-use/commands.ts, with a keep-in-sync comment + round-trip test against drift); or imported from browser-use/commands. Prefer importing for reuse.
- The contract table `forgeProtocolSessionMethodContracts` gains `[interactionBrowserExecute]: { params, result }`.

## 4. BrowserControlPort (agent-side port)

- Location: `apps/spark-cli/packages/contracts/src/interfaces/browser-control.port.ts` (new), exported from `interfaces/index.ts`.
  ```ts
  export interface BrowserControlPort {
    execute(input: {
      sessionId: string;
      command: BrowserCommand;
      traceContext?: TraceContext;
      signal?: AbortSignal;
    }): Promise<BrowserCommandResult>;
  }
  ```
- Source of the `BrowserCommand`/`BrowserCommandResult` types: agent contracts need them. Since `@spark/shared` is shared by both sides, contracts can `import type { BrowserCommand } from "@spark/shared"` (confirm contracts depends on @spark/shared; if not, define mirror types inside contracts + a round-trip test).

## 5. Port injection chain (same path as executionPort)

`browserControlPort` passes through the whole chain exactly like `executionPort`:
- `ForgeAppOptions` (`bootstrap/src/app/types.ts`) gains `browserControlPort?: BrowserControlPort` (optional; when absent, agent.browsers reports unavailable).
- `create-app.ts` passes `options.browserControlPort` into the agent-runtime deps (mirroring executionPort at lines 220/346/394/437).
- `ToolExecutionContext` (`core/src/tool/types.ts`) gains `browserControlPort?`; `call-runner.ts`/`impl.ts`/`agent-runtime.ts` pass it through when assembling context (mirroring executionPort).
- T6's node_repl handler picks it up from `context.browserControlPort` and injects it into the browser-client's `execute`.

## 6. Verification points (T3 unit tests)

- `browserCommandSchema` parse/reject (each method + strict rejects extra fields).
- `forgeBrowserExecuteParamsSchema`/`ResultSchema` round-trip (construct → parse → identical).
- Method table entry exists: `forgeProtocolMethods.interactionBrowserExecute === "interaction/browserExecute"`; the contract table holds the entry and params/result are zod schemas.
- If the protocol command schema and browser-use/commands are declared separately: one round-trip test proves both parse the same object identically (drift guard).
- typecheck: the whole chain compiles after SparkAppOptions/ToolExecutionContext gain the fields.
