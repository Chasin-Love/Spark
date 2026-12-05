# node_repl three-tool spec (T2, historical implementation)

> 2026-07-13: this spec records the old core built-in route, superseded by
> `docs/browser-use/2026-07-13-node-repl-mcp-runtime-spec.md`. The current official browser-use plugin exposes
> `mcp__node_repl__js*` through the real `node_repl` MCP server; the old handler remains only as compatibility code and is no longer enabled by the plugin.

> Status: implemented.
> Parent: `2026-07-07-browser-use-cdp-node-repl-spec.md`; depends on T1 `NodeReplSession`.
> Scope: wrap the `NodeReplSession` engine as the agent's three built-in tools (`js`/`js_reset`/`js_add_node_module_dir`). General infrastructure, decoupled from browser.

## 1. Tools (built-in, no mcp__ prefix)

| Tool name | Input | Output | Semantics |
|---|---|---|---|
| `js` | `{ code: string }` | `{ result?, logs, error? }` | Executes code in this session's persistent REPL |
| `js_reset` | `{}` | `{ ok: true }` | Rebuilds the context, clearing cross-call state |
| `js_add_node_module_dir` | `{ dir: string }` | `{ ok: true, dirs: string[] }` | Appends a module resolution directory |

## 2. Three-layer landing points

- **contracts** `apps/spark-cli/packages/contracts/src/tools/node-repl.ts` (new):
  - `JsInputSchema`/`JsOutputSchema`, `JsResetInputSchema`/`...Output`, `JsAddModuleDirInputSchema`/`...Output` (zod), each with a JsonSchema from `toToolJsonSchema()`.
  - Add `export * from "./node-repl.js"` in `contracts/src/tools/index.ts`.
- **core handler** `apps/spark-cli/packages/core/src/tool/handlers/node-repl.ts` (new):
  - Module-level `const sessions = new Map<SessionId, NodeReplSession>()` (persistent across tool calls, key=`context.sessionId`).
  - `getSession(ctx)`: creates `new NodeReplSession({ injectedGlobals })` when absent (injectedGlobals empty at T2; T6 injects browser execute + agent).
  - Three `ToolEntry` exports: `jsToolEntry`/`jsResetToolEntry`/`jsAddModuleDirToolEntry`.
  - `js` handler: `session.run(code, { signal: ctx.abortSignal })` → returns `{result,logs,error}`; large logs go to a `resultBudget` artifact (per CLAUDE.md large-result persistence).
  - session lifecycle: kept resident in the Map for now (P0 is enough); can later dispose on session close (handled by the T9 lifecycle task).
- **registration** `handlers/index.ts`: add the three entries to `builtInTools`; add `includeNodeRepl?: boolean` to `RegisterBuiltInToolsOptions`, registering only when the switch is on (desktop on, plain CLI as needed).

## 3. ToolEntry key fields

- `metadata`: `readOnly:false`, `destructive:false`, `concurrentSafe:false` (shared context must serialize), `sideEffectScope:"system"`, `riskLevel:"high"`, `needsApproval:true`, `timeoutMs` (js default 60s, js_reset/add_dir short).
- `permission`: `permission:"node_repl"`, `riskLevel:"high"`, `sideEffectScope:"system"`, `needsApproval:true`, `patternSources:["code"]` (js). Rationale: vm has the same power as bash and can run arbitrary JS.
- `timeout`/`cancellation`: reuse the default policy; the js handler passes `ctx.abortSignal` through to `run`.
- `formatModelContent`: organize `{result,logs,error}` into model-readable text (error first, logs next, result last).

## 4. Safety and errors

- The handler's `run()` already returns structured errors without throwing; the handler adds a try/catch fallback for session-acquisition failure.
- Large output: logs over the threshold go to an artifact (`resultBudget` strategy:"artifact"), returning only a preview + reference.
- Concurrency: `concurrentSafe:false` lets the runtime serialize js calls on the same session (the shared vm context cannot run concurrently).

## 5. Verification points (T2 unit tests `packages/core/tests/node-repl-tools.test.ts`)

- `js` executes `globalThis.x=1` and a later `js` reads it (same sessionId reuses the session).
- Different sessionIds are isolated (separate sessions).
- State cleared after `js_reset`.
- `js_add_node_module_dir` accumulates and echoes dirs.
- js throwing → output contains a structured error, no throw.
- Large logs → artifact preview (if the test stubs artifactStore).
- schema: JsInputSchema parse/reject; JsonSchema generation non-empty.
- registration: with `includeNodeRepl` on, the three tools are in the registry; off, they are not.

## 6. Chat-area display spec

### 6.1 Change summary and clarification record

| Field | Conclusion |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| User-visible goal | Ordinary users only see "what is happening, whether it finished, and what result came back" (「正在做什么、是否完成、得到什么结果」), with no tool implementation names or raw protocol structures |
| Summary title | Newly initiated `js` must provide `input.title`, which the UI shows verbatim first; only old records missing a title get status-based fallback text |
| Operation icon | Browser operation cards use Lucide `square-mouse-pointer`, expressing web pointing and clicking semantics |
| Result hierarchy | Expanding the tool shows the result first; executed code and error stacks go into the secondary "View execution details" (「查看执行细节」) |
| Result cleanup | The dedicated card removes the `=> ` completion-value marker from projected text; underlying results, persisted content, and model communication stay unchanged |
| Result presentation | Keep the inner "Result" (「结果」) title and the result-area border; remove the outermost card wrapping result, images, and execution details; copy and wrap actions remain |
| Details entry | "View execution details" (「查看执行细节」) uses the subtle hint text color by default and the primary text color on hover; all states keep a transparent background |
| Code cleanup | Executed content removes leading blank lines from the input while keeping the first meaningful line's own indentation |
| Raw data | Raw JSON such as `toolId`, `toolName`, `kind`, `raw` is not shown in the normal chat area, kept only for the developer debugging entry |
| Auxiliary tools | `js_reset` shows "Reset operation environment" (「重置操作环境」), `js_add_node_module_dir` shows "Configure run directory" (「配置运行目录」); on success `{ ok: true }` is not shown |
| User confirmation | 2026-07-13: the user confirmed the UI must not emit technical terms like `js`, `javascript`, and confirmed the user-friendly scheme above |

`input.title` is user-visible product copy. The tool contract must require the model to describe this operation's goal in the current user's language; implementation names cannot serve as titles. Dynamic titles are kept verbatim, never guessed or translated by the UI; the runtime keeps accepting old calls without titles, and the UI provides localized fallback only for old records.

### 6.2 Domain and state boundaries

| Domain | Decision |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| UI renderer | New dedicated display and output normalization; the generic fallback's Parameters / Result / raw JSON is not reused |
| Tool identity | The three tools belong to one display family, routed by exact tool name, with no fuzzy title/kind guessing |
| Agent runtime / protocol | Execution, permissions, result budget, events, and schema unchanged; keeps consuming existing input/output/raw |
| Desktop / Web / mobile | Share the `packages/ui` renderer; narrow screens stack vertically, no desktop-only interactions |
| Continuous / replayable | Only the final UI projection changes; `desktop-continuous` and `web-remote-replayable` delivery and recovery semantics are unchanged |
| Theme / locale | Semantic tokens only; new Chinese/English copy added; dynamic `input.title` keeps its original text |

The state authority remains the tool call's `status/input/output/raw`. The UI may normalize the same result from provider-projected strings, `{ type: "text", value }`, or `rawOutput` structures, but must not write parsed results back to session/store

### 6.3 Candidate combinations and pruning

| Case ID | Preconditions | Display result | Status |
| --------- | ----------------------------------- | -------------------------------------------------------------------------------- | -------- |
| NRP-UI-01 | `js` running, user-friendly title exists | Summary shows title + "Processing" (「处理中」); no tool implementation name | accepted |
| NRP-UI-02 | `js` completed, text result | Summary shows title + "Completed" (「已完成」); expanded view puts result first, code in secondary details | accepted |
| NRP-UI-03 | `js` completed, no title, no output | Summary shows "Operation completed" (「操作已完成」); expanded result shows "No displayable result" (「没有可展示的结果」) | accepted |
| NRP-UI-04 | `js` failed, structured error/stack | Summary shows "Operation failed" (「操作失败」); readable reason goes to result, code and stack to secondary details | accepted |
| NRP-UI-05 | `js` result over budget and persisted | Shows the cleaned preview, result size, and "View full result" (「查看完整结果」); the `<persisted-output>` wrapper is not shown | accepted |
| NRP-UI-06 | `js_reset` completed | Shows "Operation environment reset" (「已重置操作环境」), success JSON not expanded | accepted |
| NRP-UI-07 | `js_add_node_module_dir` completed | Shows "Run directory configured" (「已配置运行目录」) plus the target directory, success JSON not expanded | accepted |
| NRP-UI-08 | Desktop or mobile, light/dark theme, Chinese/English locale | Reuses the same vertical layout and semantic tokens; static copy follows locale | accepted |
| NRP-UI-09 | Browser operation tool summary | Uses Lucide `square-mouse-pointer`; other tool icons unaffected | accepted |
| NRP-UI-10 | Newly initiated `js` call | The tool contract requires a user-readable `title`; streaming and completed states both prefer this title | accepted |
| NRP-UI-11 | Projected completion-value text starting with `=> ` | User results show only the body, no technical marker; other tools and underlying results unaffected | accepted |
| NRP-UI-12 | Expanding a plain text result | Shows the "Result" (「结果」) title, body, and action buttons, keeping the result-area border; the outermost card is not shown | accepted |
| NRP-UI-13 | Hovering "View execution details" (「查看执行细节」) | Text goes from subtle hint color to primary text color, no background color appears | accepted |
| NRP-UI-14 | Executed content starting with one or more blank lines | Blank lines are removed for display, keeping the first meaningful line's indentation | accepted |

The following combinations are pruned by invariants: provider/model does not change display semantics, so one structured and one text projection representative are kept; workspace identity takes no part in display decisions; continuous/replayable does not change the final tool call card and only handles its own event delivery; the reset/add-dir success payload carries no extra user information, so the raw object is not shown.

### 6.4 Verification evidence

- identity unit tests: all three exact tool names enter the dedicated family; other unknown tools still use fallback.
- parser unit tests: cover title/code, leading blank lines in code, string output, completion-value marker cleanup, text wrapper, structured logs/result/error, and the persisted large-result envelope.
- renderer unit tests: cover dedicated routing, user-friendly summary, the result area keeping title and inner border without an outer card, the transparent details entry, secondary execution details, reset/add-dir, and the normal view showing no Parameters, Result, raw JSON, or tool implementation names.
- This change adds no conversation E2E: desktop and mobile share the same renderer, so component tests prove the responsive DOM contract first; if device-side differences or replay-recovery-specific state appear later, add catalog/matrix and formal E2E then.
