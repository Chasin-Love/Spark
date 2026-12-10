# CUA `get_app_state` user title

## Feature Summary

| Field            | Value                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| Developer intent | Have the model provide a specific, user-readable action title for "reading the app UI", so not every observation action shows the same generic copy |
| Capability       | Computer Use observation tool projection                                                            |
| Change layer     | validation + presentation                                                                           |
| Operating mode   | planning                                                                                            |
| Primary seeds    | `apps/spark-cli/packages/core/src/mcp/index.ts`、`packages/ui/src/ToolCallBlocks/renderers/cua.tsx` |
| Out of scope     | Changing the Computer Use Helper permission boundary, changing `get_app_state`'s observation results, requiring other CUA tools to provide titles |

## Product Contract

- The official CUA `get_app_state` model-visible input schema must include a required `title`:
  1-120 characters, in the user's current language, describing the purpose of this read, not restating
  implementation names like `get_app_state`, CUA, or MCP.
- `title` is Spark display metadata, not an upstream `forge-cua` runtime parameter. The Core MCP bridge
  must remove it before calling `McpPort.callTool`, to avoid breaking the upstream strict schema.
- The Conversation tool card prefers `input.title`. When an old conversation or historical provider call has no title, keep
  falling back to "Read {app} app UI" or "Read app UI".
- This convention applies only to CUA `get_app_state`. Same-named tools of ordinary MCP, other CUA tools, and
  `node_repl`'s existing title contract are all unchanged.

## UI Surface Matrix

| User scenario    | UI entry                  | Shared implementation                          | Display/draft owner                        | Validation/gating                                                        | Commit action                        | Authority/persistence                                           | Mode boundary                                                                | Must remain isolated from                     |
| ---------------- | ------------------------- | ---------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------- |
| Model reads the app UI | Conversation CUA tool row | MCP descriptor projection + `CuaToolCallBlock` | Agent tool input / Conversation projection | Core injects required title; CUA server identity + `get_app_state` dual gating | `McpPort.callTool`, title stripped before the call | CUA runtime owns only the real observation parameters; title projects with the tool call history | Desktop continuous and mobile replayable display the same persisted input, delivery semantics unchanged | Upstream CUA parameter schema, other MCP, other CUA actions |

## State And Call Boundary

```text
CUA tools/list descriptor
        |
        | Core overlays the required title only for the official get_app_state
        v
Model tool contract -----> model emits { title, app_ref, ... }
                                  |
                    +-------------+-------------+
                    |                           |
                    v                           v
          Conversation projection      MCP bridge runtime call
                    |                           |
                    | display input.title          | strip title
                    v                           v
             CUA tool summary          forge-cua get_app_state
                                                |
                                                v
                                      Helper observation result
```

## Shared And Divergent Behavior

| Concern      | Shared                                  | Deliberately different                                                          | Why it matters                               |
| ------------ | --------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------- |
| Model title     | given by the model as a short title, same as `node_repl` | CUA title is overlaid by Core onto the external MCP descriptor; `node_repl` defines it in its own contract | An external CUA server should not be forced to recognize Spark UI metadata |
| UI fallback  | old and new conversations share the same CUA renderer         | new calls prefer the model title; old calls keep the localized fixed copy                                    | historical tasks must remain renderable                       |
| runtime parameters | original `app_ref`, `detail` and other parameters pass through as-is | only `title` is removed before dispatch                                                   | must not change observation semantics or upstream compatibility                 |

## Feature Relationships

| Rank           | From                    | Semantic edge                   | To                             | Why inspect it                       | Evidence                |
| -------------- | ----------------------- | ------------------------------- | ------------------------------ | ------------------------------------ | ----------------------- |
| must-inspect   | CUA tools/list          | projects model contract through | Core MCP bridge                | required fields must really enter the provider schema | `registerMcpTools`      |
| must-inspect   | Core MCP bridge         | strips display metadata before  | CUA runtime                    | the upstream contract has no title           | `McpPort.callTool`      |
| must-inspect   | Conversation projection | renders title in                | CUA tool card                  | the user needs to see the model's specific purpose       | `CuaToolCallBlock`      |
| invariant-only | CUA title projection    | must not change                 | Helper/broker authorization    | title is unrelated to permissions, tokens, or the TCC owner  | CUA broker spec         |
| invariant-only | CUA title projection    | must not change                 | continuous/replayable delivery | title is just part of the existing tool input   | conversation projection |

## Must-Preserve Invariants

| Invariant                                    | Surfaces/modes                           | Proof needed                           |
| -------------------------------------------- | ---------------------------------------- | -------------------------------------- |
| Only the official CUA `get_app_state` requires a title    | local/current/legacy server names        | bridge unit tests cover the CUA and ordinary MCP boundaries    |
| `title` is not sent to the upstream CUA                     | Agent runtime                            | `McpPort.callTool` parameter assertions            |
| Old conversations without title stay readable                      | Desktop/Web/Mobile history               | renderer fallback unit tests                 |
| Model title takes precedence over the fixed app copy in the tool card       | Desktop/Web/Mobile conversation          | renderer summary unit tests                  |
| Computer Use Helper permissions and remote attachment semantics unchanged | macOS desktop-local / mobile shared host | no broker, protocol, or delivery file changes |

## Codegraph Evidence

The current worktree has no callable codegraph command or index, so the depth-2 paths were checked with
feature-graph code seeds and exact symbol search, without claiming a complete static call graph.

| Seed                        | Query            | Direct callers / key path                                                          | Depth | Interpretation                                                |
| --------------------------- | ---------------- | ---------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------- |
| `registerMcpTools`          | symbol/file scan | MCP tools/list → `createMcpToolEntry` → ToolRegistry contract / `McpPort.callTool` | 2     | the same bridge owns both the provider schema and the runtime dispatch boundary |
| `CuaToolCallBlock`          | symbol/file scan | `ToolCallBlock` CUA route → summary projection                                     | 2     | the summary currently uses fixed i18n copy, so title precedence can be added safely       |
| `buildNodeReplDisplayModel` | symbol/file scan | node_repl input title → renderer summary                                           | 2     | the existing product precedent is model title preferred, implementation-name fallback                |

## Graph Delta

| Status    | Node/edge                                        | Semantic reason                                     | Action         |
| --------- | ------------------------------------------------ | --------------------------------------------------- | -------------- |
| confirmed | `capability.computer-use` aliases/docs           | the `get_app_state` user title becomes searchable product semantics          | update the feature graph     |
| confirmed | `service.cua-tool-contract-projection`           | the Core bridge owns the model-schema overlay and runtime stripping boundary | add node and edges   |
| confirmed | `surface.computer-use-task-experience` code seed | the dedicated CUA renderer is the current user-visible landing spot                | add code seed |

## Boundary Decisions And Pruning

| Boundary       | Decision                                  | Includes                                                            | Excludes / prunes                       | Source                    |
| -------------- | ----------------------------------------- | ------------------------------------------------------------------- | --------------------------------------- | ------------------------- |
| Tool scope       | only `get_app_state` changes                      | current official, `computer-use`, and legacy `forge-cua` server identities | other tools like screenshot, click, type      | user request                  |
| Title authority | the model input.title is the display authority for new calls | 1-120 characters, user language                                                | the UI rewriting the model title a second time by app name          | user request + node_repl precedent |
| Upstream compatibility       | title is stripped before Core dispatch             | provider contract, history projection                               | modifying or upgrading the external CUA package schema       | current dependency boundary              |
| History compatibility       | missing title uses the existing i18n fallback           | old sessions, old providers                                             | migrating historical inputs                        | compatibility invariant              |
| Multi-client matrix       | pruned by projection invariants                          | representative renderer unit-test semantics for Desktop and mobile each                      | expanding the theme/locale x clientMode Cartesian product | no layout or delivery change    |

## Accepted Cases

| Case ID      | Setup                   | Action               | Assertions                                         | Evidence layers | E2E status |
| ------------ | ----------------------- | -------------------- | -------------------------------------------------- | --------------- | ---------- |
| CUA-TITLE-01 | official CUA descriptor | register `get_app_state` | `title` required in the model schema with the original required fields kept | contract unit   | automated  |
| CUA-TITLE-02 | model call with title        | execute tool handler    | `McpPort.callTool` receives the other parameters but no title        | runtime unit    | automated  |
| CUA-TITLE-03 | new CUA tool row         | render summary         | prefer the model title, never show the fixed app summary            | UI unit         | automated  |
| CUA-TITLE-04 | history row without title       | render summary         | fall back to the existing localized app summary                          | UI unit         | automated  |

## Planning Handoff

| Item             | Destination                                        | Status     |
| ---------------- | -------------------------------------------------- | ---------- |
| Spec update      | this document                                               | complete   |
| Case catalog     | this document's Accepted Cases                                | complete   |
| Coverage matrix  | this document's Accepted Cases                                | complete   |
| Decision backlog | none                                               | complete   |
| E2E handoff      | no new E2E; contract/runtime/UI unit tests cover this round's boundary | not-needed |
