# Session capability attribution header: `x-zcode-session-features`

## Background

Online statistics need to filter model requests by "which capabilities the session has used", for example looking only at sessions that used dynamic workflows. The existing attribution headers
answer a different question:

| Header | Question answered | Value |
| ---------------------- | ------------------------ | -------------------------- |
| `x-zcode-session-type` | Which kind of session the request belongs to | 4 fixed values, already in use on the server |
| `x-zcode-query-source` | Which call site sent this request | Single value, mutually exclusive |

"Which capabilities have been used" is multi-valued and accumulates as the session goes on, and neither header above can express it. Without a dedicated header, the statistics side can only
scan the request body text. With a long context the request body is truncated or emptied, so scanning is both slow and lossy.

## Goals

- Every outbound model request inside a session sends `x-zcode-session-features`, with the value being the capability tags this session has used **so far**.
- Tags only grow and never shrink: compact, rewind and cold resume never revoke existing tags.
- Each session reports only the capabilities it used itself. Subagents and workflow child actors are independent sessions, have no tags when born,
  and do not inherit the parent session's tags.
- All capability tags share one header and one vocabulary; new capabilities later only append tags and do not add headers.
- Same as the other attribution headers: used only for statistics, diagnosis and audit, and not as a basis for auth, billing, rate limiting or business routing.

## Non-goals

- Do not modify the headers in the provider static config.
- Do not put code, paths, tool parameters or similar content in the header, only fixed tag names.
- Do not roll the child session's tags up to the parent session. The statistics side aggregates by `x-zcode-trace-id` itself.

## Header format

- The value is comma-separated tags, sorted in dictionary order and deduplicated, for example `workflow_auto,workflow_cmd`.
- Each tag matches `^[a-z0-9_]{1,64}$`, and the whole value is at most 256 characters.
- When this session has no tags the header is not sent. When the value is invalid the whole header is omitted, and does not fall back to the same-name header in the provider static config.
- Same-name headers in the provider static config (case-insensitive) are always removed, so the attribution value cannot be overridden by static config.
- Workspace standalone requests (`scope: "workspace"`, for example git commit message and connection tests) do not send this header:
  such requests borrow the runtime of some session in the same workspace, and carrying tags would leak that session's capabilities onto unrelated requests.

## Tag vocabulary

The vocabulary is defined in `ModelRequestSessionFeature` in `contracts/src/model/invocation-context.ts`. Rules:

- Tag names are lowercase snake_case, and once published their meaning is not changed.
- Append only, no renaming; a deprecated tag keeps its constant and its name is not reused.

| Tag | When it is set | Can it be derived from history on cold resume |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workflow_cmd` | The user-typed built-in `/workflow` command is expanded into a workflow template. Not set when the gray release is off and the command is not expanded | Yes: the original user message starts with `/workflow` |
| `workflow_auto` | The model called `CreateWorkflow` and successfully started a background run (tool output `status: "backgrounded"`). Not set on compile failure or when the host has no run port. A GUI directly starting a saved workflow is not a model call, and is not set | Yes: the display of the `CreateWorkflow` tool result is `create_workflow` and `ok: true` |
| `workflow_auto_attempt` | The model called `CreateWorkflow` and this call has a settled result, whether success or failure: set for a successful start, compile failure, no run port, parameter validation failure, and a handler throw. Not set when the error type is `permission_denied` (rejected at permission confirmation, or blocked by a hook or rule) or `tool_not_found` (this session has not registered the tool). A GUI direct start does not set it (see below) | Partly: the status of the `CreateWorkflow` tool part is `completed`; a part in `error` status cannot tell a permission denial apart, so it relies only on the entry (see below) |
| `tool_search_native` | The ToolSearch mode **actually in effect** for the main loop request is native. Take the request preparation result `prepared.toolSearch` (`enabled` true and `mode` `native`), not the setting value: when the setting is `auto` it is resolved to native or local per Model; with no deferred tools or a missing control tool it is actually off and not set | No, relies only on the entry (see below) |
| `tool_search_local` | Same as above, with the actually effective mode being local | No, relies only on the entry |
| `tool_search_called` | The model called ToolSearch and it executed successfully. In local mode the name the model sees is `LocalToolSearch`, and the executor uniformly changes it to the canonical name `ToolSearch`; judge with `isToolSearchName`. No matching result (`No matching deferred tools found`) also counts as a successful call. An execution failure (for example the request did not enable ToolSearch) does not set it | Yes: the name of the assistant tool part satisfies `isToolSearchName` and the status is `completed`. The pending/running stage writes the original name and the completed stage writes the canonical name, and both forms are covered |
| `browser_use` | Model code called the browser runtime through node_repl: set as soon as a `list` or `execute` request reaches the browser proxy broker on the main thread of node-repl-host, whether the result succeeds or fails. Not set when the model only mentions it in code and the code never executes the call; also not set when the request is rejected in the Worker and does not reach the broker (see below) | No, relies only on the entry (see below) |
| `computer_use` | Model code called any CUA API through node_repl: set once the request reaches the CUA broker on the main thread, whether success or failure, and also when rejected on the broker side; not set when it only bootstraps or is rejected on the Worker thread (see below). The old MCP tool only recognizes tools registered through the official CUA certification (the registry entry's `permissionCapabilityGroup` is `official_cua`), set once there is a settled result, likewise regardless of success or failure | No, relies only on the entry (see below) |
| `site_deploy` | Set as soon as the official command endpoint receives this session's `POST /api/v1/sites/{siteId}/deployments`, regardless of the result: no login identity, upstream unreachable and non-2xx all set it. Other methods and paths do not set it (see below) | No, relies only on the entry |

`workflow_auto` only expresses the fact "CreateWorkflow succeeded once" and does not exclude `/workflow`. When the user first types `/workflow`
and the model then calls CreateWorkflow, both tags appear together. Definitions such as "initiated by the model itself" are derived by the statistics side by combining tags.

Supplementary rules for the CreateWorkflow attempt definition:

- Why a new tag: `workflow_auto` is the "successful start" definition, and a session that called CreateWorkflow but failed to compile, failed validation or
  threw every time would not be selected by the statistics side, so the failure rate in the sample would be too low (the same reason BUA/CUA moved to the "real attempt" definition).
  The meaning of a published tag cannot be changed, so `workflow_auto_attempt` is added and `workflow_auto` stays unchanged. On a successful start both tags
  appear together, and `workflow_auto_attempt` is a superset of `workflow_auto`.
- The mark is set when tool results settle (`settleToolResults`), the same entry as `workflow_auto`, and is carried from the next request. Parameter validation,
  `resolveInput` (skill gate, disk reads), validation after hook rewriting, and permission judgment all exit early inside the executor, and the failure results they return also go through
  settlement, so no separate marking is attached.
- `permission_denied` is excluded: the capability was not really used. At the result level only the error type is kept and who denied cannot be told, so the following cases are
  excluded together: the user rejects or Refines in the confirm window; a PreToolUse hook blocks or a PermissionRequest hook answers deny;
  disallowedTools, project deny rules, auto mode; in non-guarded mode the broker throws a non-CoreError
  (`permission-flow.ts` wraps it as `Permission request failed`).
- Permission-stage failures that count: a broker failure in guarded mode (`tool_execution_failed`, `permission_timeout`,
  `configuration_error`), a broker timeout (`permission_timeout`), and a user stop while waiting for confirmation or before execution
  (`tool_cancelled`). The model really did initiate the call, and the statistics side can tell them apart from the full log. Plan mode does not block CreateWorkflow:
  it declares `alwaysAsk`, and a dialog asks for confirmation in any mode, the same as ordinary mode.
- `tool_not_found` is excluded: the workflow child actor structurally disables CreateWorkflow, and it is also not registered when the gray release is off or before on-demand activation;
  when the model calls it out of thin air the tool name in the result is still `CreateWorkflow`, and not excluding it would wrongly mark these sessions. When a `DeferredToolCall` wrapper call
  fails at the admission stage the result keeps the wrapper name, which does not match anyway.
- A GUI directly starting a saved workflow does not go through settlement: it only writes one user message with `workflowLaunch` metadata, and registers the background task with a synthetic
  descriptor, and writes no CreateWorkflow tool part, so neither tag is set, and history derivation does not match either.
- History derivation only recognizes a `completed` CreateWorkflow tool part (a successful start, no run port and a compile failure all land as
  `completed`), and does not look at display. A part in `error` status stores only the free-text `error` and `metadata.modelContent`, and does not store the
  error type; the user's rejection feedback and a hook's reason are arbitrary text and cannot tell a permission denial apart, so it is not adopted and relies only on the entry.
  The impact is limited: only a session whose entry is missing (read/write failure, fork child session, a session from before the upgrade) and where every attempt ended in `error` would
  carry fewer tags. A pending/running part has no settled result and does not match.

Supplementary rules for the ToolSearch tags:

- The mode tags are set only on main loop requests, that is the main_turn / subagent / workflow_child requests sent by `turn-loop`.
  compact, goal completion check and Memory also call `prepareRuntimeProviderRequest` but set no tag. Even if a compact request
  carries ToolSearch definitions, it is only used for summaries and executes no tools. The marking is done in the caller `turn-loop`, and the request preparation step itself still writes
  no state (`docs/design/v2/tool/19-tool-search.md` "Standalone request preparation step").
- The mode tags are set after request preparation and before the model call, so this request already carries them. `tool_search_called` is set when tool results settle,
  and is carried from the next request.
- The mode is fixed by the latest setting at creation and at cold resume, and the same session may have used two modes before and after, in which case `tool_search_native` and
  `tool_search_local` appear together.
- The mode tags cannot be derived from history: the announcement metadata `toolSearchAnnouncement` is unrelated to the mode, and the mode only affects the rendered wording;
  the ToolSearch result is stored as the same `tool_reference` array in both modes (`state.metadata.modelContent`),
  and local only expands it into text during request projection. Although local leaves a trace on the tool part called through
  `DeferredToolCall` (`modelCallWrapper`), it covers only sessions that actually used the wrapper call,
  and is asymmetric with native, so it is not adopted. The impact is limited: every new turn re-marks the tag by the then-effective mode before the first request,
  and only when the entry is missing is the mode before cold resume lost.

Supplementary rules for the BUA/CUA tags:

- The definition is "real attempt", not "success". The tag decides which sessions the statistics side puts in the BUA/CUA category, and the statistics side then computes
  the success rate from the full log. If only successful sessions were tagged, sessions whose calls all failed (no permission, app not found, browser not connected) would not be
  selected, and the failure rate in the sample would be too low. So it is set as long as the request reaches the main thread broker, and a result of `ok: false`, `isError` or
  a throw makes no difference; whether the whole tool result is `isError` is also not looked at: a cell may call successfully first and have later code error.
- node_repl executes in the `node-repl-host` child process, and core can only learn from the tool result's `_meta` that the runtime was called. The two keys
  are produced by the node_repl call ledger (`docs/design/v2/tool/20-node-repl-call-ledger.md`), from the same source as `zcode/nodeReplCuaApp` and
  the screenshot subscript:
  - When the browser proxy broker receives a `list` / `execute` request carrying this call's token it records `facts.browserUse`. It is recorded before checking
    upstream and forwarding, so an upstream error or a command `ok: false` also counts.
  - When the CUA broker receives a request carrying this call's token it records `facts.computerUse`. It is recorded before request format validation and the subagent check,
    so a broker-side rejection, a runtime throw and a result `isError` all count.
  - A request with an invalid token (forged, expired, call already ended) is not recorded.
  - `toMcpRunResult` first deletes keys of the same name in `_meta` (the model can write them through `nodeRepl.setResponseMeta`,
    `nodeRepl.emitStructuredResult` or an embedded `_meta`), and then writes back only from the ledger's facts
    `zcode/nodeReplBrowserUse: true` / `zcode/nodeReplComputerUse: true`. The result message sent by the Worker is treated only as content,
    and a cell impersonating a result through `require("node:worker_threads").parentPort.postMessage(...)` cannot write these two keys either
    (MR !3207 review CR-01).
  - core reads these two keys only when the tool name is `mcp__node_repl__js`. A third-party MCP can also write keys of the same name in its own result,
    which must not be trusted.
- Known gap (same as the ledger): a cell can connect to the node-repl-host main thread through `node:inspector` to run code, altering the ledger or result
  assembly (20-node-repl-call-ledger.md "Trust boundary"). These two keys are affected too, and until this gap is closed they cannot be treated as a strong guarantee
  against a cell. What is affected is only the statistics signal, and triggering it requires deliberately writing such code.
- Recording only on the broker side means the keys cannot be forged through an impersonated Worker result; the cost is that attempts rejected in the Worker and never
  reaching the broker are no longer counted:
  - A cell that only ran the `setupComputerUseRuntime` bootstrap and called no CUA method at all: at SDK bootstrap only the Worker-side
    bridge's `assertAvailable` is called, and no request is sent.
  - A CUA attempt inside a subagent: the Worker-side bridge checks `runtime_scope` before bootstrap and before each method call, and on finding a subagent
    it reports directly `Computer Use is not available in subagent`. The same-named check on the broker side only catches requests that bypass the bridge and connect directly to the
    socket, and such requests are counted.
  - When node-repl-host did not get the CUA Helper credentials, or Spark has no browser upstream configured: there is no broker address in the Worker,
    and the bridge reports unavailable directly.
  - A call from an old cell after a kernel reset: the bridge reports binding stale and sends no request.
- Known boundary: timeouts, crashes and stops produce no trusted key. Accounting is on the broker side, and a request that reached the broker before the timeout is also recorded in the
  ledger; but when a cell exceeds `timeout_ms` (default 60s, cap 120s) or the Worker exits early, `tools/call` ends with an MCP protocol error
  (for example `The operation was aborted due to timeout`, `node_repl worker exited before returning a result`),
  which does not go through `toMcpRunResult`, the ledger entry is closed when the call ends, and facts enter no result; when the user stops, core cancels this
  call directly. The timeout core gives node_repl is 600s (`bootstrap/src/app/built-in-node-repl.ts`), so timeouts all happen on the host side.
  The tag is session-level, and only a session where "every cell that called the runtime ended in a timeout, crash or stop" would be missed, for example the CUA Helper
  never coming up. The statistics side can use a random sample that does not depend on this tag to estimate the share of such sessions. The fix is to make timeouts and crashes return an
  result with facts and `isError`; this would change what the model sees on every node_repl timeout (now only one line of error, and the logs before the timeout are
  also lost), and is evaluated in a separate MR.
- The existing `zcode/browserUse` is not reused: it is written when the browser backend returns meta, is also written when the command fails, and is part of the Browser Use
  meta contract (`docs/browser-use/2026-07-10-browser-use-spec.md`), and its meaning does not change with this rule.
- Calls reaching the browser proxy all come from model code, including SDK methods such as `browser.finalize()` and `nameSession()`;
  lifecycle commands such as closeSession and turnEnded are sent by the host through `browserControlPort`, and do not go through the bridge in the Worker or the
  proxy. So `list` and `execute` set the tag as soon as a request is received, with no exclusion list.
- The node_repl path cannot derive history: when a tool part is stored it saves only `display`, `serialization` and the like, and not `_meta`;
  the node_repl display also has no browser marker. The CUA display carries the target app `app` field, but `list_apps` and
  `request_access` do not have this field, so only part can be derived, and it is not adopted. A string derivation from the `code` field is not used: the model only
  mentioned in a comment and the code never executes the call also matches. The impact is limited: only when the entry is missing (read/write failure, fork child session) would the tag
  be missing, and it is filled in the next time the session calls the runtime.
- The old computer-use MCP tool recognizes only the official CUA certification: the registry entry's `permissionCapabilityGroup` is
  `official_cua`, a value written by `core/src/mcp/index.ts` only when the unforgeable official authority gate holds. It is not judged by tool name
  prefix: since 2026-09-18 the official CUA goes through node_repl and the plugin no longer declares an MCP server, so tools whose names carry
  `mcp__computer-use__` / `mcp__computer_use__` mostly come from a third-party server of the same name. The stored tool part carries no certification
  information, so this path likewise cannot derive history and relies only on the entry.

Supplementary rules for the Sites deployment tag:

- It is set at the official command endpoint (`docs/design/v2/official-command-endpoint.md`). The `zcode-site` CLI holds no credentials, and the Sites API all goes through
  this endpoint, which recognizes the session by session token. It only looks at whether the create-deployment API was called, not at the result.
- When the endpoint receives a request it first calls back the observer of that session, then takes the identity and forwards, so the tag is already in memory before Bash finishes, and the
  first model request after that is sure to carry it. When the CLI fails before sending the request (for example a local check fails), the endpoint receives no request and does not set it.
- Exception: a subagent shares the parent session's execution port and endpoint token, so a deployment in a subagent is marked on the parent session, and the subagent's own requests
  do not carry it.
- History cannot be derived: the messages hold only the command text and the CLI output, and no derivation from the text is made.

## State owner and timing

```text
Marking (calls only the owner's single entry)               owner: AgentRuntime (one instance per session)
─────────────────────────────────          ───────────────────────────────────────────
/workflow expansion (bootstrap create-app) ──┐    sessionFeatures: Set (in memory, the only source of truth)
tool result settlement (settleToolResults)     ──┤
after main loop request preparation (turn-loop)       ──┤
official command endpoint receives create deployment (create-app)──┴─▶  recordSessionFeature(tag)
                                              ├ tag already present: no-op
                                              ├ new tag: add to the Set synchronously
                                              └ session already persisted: queue a session entry write
                                                (serial; read the entry first, merge, then write; failure only logs warn)

Outbound request: the runtime model handle reads a snapshot of the Set on each generate/stream call
          -> call context modelRequestSessionFeatures -> adapter writes the header
```

- Marking updates memory synchronously, so the first model request sent after marking always carries the new tag, and does not depend on the persistence result.
- The session entry type is `runtime/session_features`, the id is fixed as `${sessionId}:runtime-session-features`,
  and data is `{ features: string[] }`. The write is an idempotent upsert, with `touchSession: false`.
- Writes run serially and, when executed, read the latest set and merge it with the tags already in the entry, so a write that finishes later always contains all the tags of the write that finished earlier.
- When the session is not yet persisted only memory is updated; after the first persistence (`ensureSessionPersisted`) it is written once more.
- State lives in a runtime field, not in config: a workflow child actor expands the whole config of the parent runtime, and
  putting it in config would carry the parent session's tags to the child session.

## Inheritance and recovery

| Scenario | Behavior |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| compact | Unchanged. The tags are in runtime memory and the entry, unrelated to message trimming |
| rewind | Unchanged. "Used" does not roll back with the branch |
| cold resume | Tags = the tags in the entry union the tags derived from all persisted messages (including those before the rewind). When the union is larger than the entry, the entry is written back |
| fork | The parent session's entry is not copied. When a fork child session resumes, the tags are derived from the copied history, so it inherits the tags that existed up to the fork point. A side chat (`x-zcode-session-type: side_chat`) is also created through fork and likewise inherits; the statistics side can tell them apart by session-type |
| subagent, workflow child actor | Empty when the new runtime is born, recording only the capabilities it used itself |
| hot resume | Reuses the same runtime, tags unchanged |

When a tag outside the vocabulary appears in the entry (for example coming back from a downgrade from a newer version) that tag is ignored: it does not enter memory and is not kept by later writes,
so during the downgrade, as soon as a new tag is set once more, it is deleted from the entry. When it must be kept across versions, a storage rule is designed separately.

Entry reads and writes are both best-effort, tags are only used for statistics, and must not change the result of the main flow:

- Before each write the entry is read first and unioned with the in-memory set before writing, and the tags read are also merged back into memory; if it cannot be read this write is skipped.
  So the **tags in the entry that the current version can recognize** are never overwritten by fewer tags, including tags that history derivation cannot derive;
  tags outside the vocabulary are not within this guarantee (see above).
- A write failure only logs warn, and the in-memory tags are kept.
- When reading the entry fails at cold resume (for example SQLite busy) only warn is logged, the tags take only the part derived from history, resume completes as usual,
  and no write-back is made. A later mark re-reads the entry and merges before writing, and when the read succeeds the tags originally in the entry also return to memory.

## Implementation locations

| Layer | Files | Responsibility |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| contract | `contracts/src/model/invocation-context.ts`, `contracts/src/interfaces/session-store.port.ts`, `contracts/src/interfaces/mcp.port.ts` | The tag vocabulary and call context fields, the entry type, the node_repl trusted meta key |
| app (core) | `core/src/runtime/session-features/` (managed module `session-features`) | owner: marking entry, entry reads and writes, cold resume, deriving tags from tool results and history |
| app (core) | `core/src/runtime/methods/runtime-model.ts` | The runtime layer reads the tags on each call; workspace scope does not carry them |
| adapters | `adapters/src/model/runner-attribution.ts`, `runner-options.ts` | Validate and write the header, remove the static same-name header |
| bootstrap | `bootstrap/src/app/create-app.ts` | Set `workflow_cmd` on `/workflow` expansion; set `site_deploy` when the endpoint calls back for a create deployment |
| bootstrap | `bootstrap/src/official-command-endpoint/endpoint.ts` | Call back the observer of that session when a create-deployment request is received |
| app (core) | `core/src/runtime/methods/turn-loop.ts` | After main loop request preparation, set the ToolSearch mode tag by the effective mode |
| node_repl | `node-repl-host/src/call-ledger/` (managed module `node-repl-call-ledger`, including the browser proxy broker), `cua-broker.ts`, `result.ts` | The broker records on receiving a request; at result assembly the forged same-name key is deleted and the trusted key is written only from the ledger facts |

## Verification

- adapter: generate/stream both carry the header; tags are sorted and deduplicated; an empty set, an illegal tag or over-length omits the whole header; a static same-name header
  (including case variants) is removed; the value is unchanged on retry.
- runtime layer: after the same model handle gets a new tag in the middle of a session, the next call carries the new value; title, compact and tool-internal requests inherit
  the host session's tags; workspace scope does not carry them; when a subagent reuses the parent handle it carries only the child session's own tags.
- owner: repeated marking is idempotent; no entry is written when not persisted and it is written after first persistence; a write failure only logs warn and the in-memory tags are kept;
  after concurrent marking the entry contains all the tags.
- Derivation: `CreateWorkflow` sets `workflow_auto` only on `backgrounded`; compile failure and no port do not set it. History derivation covers
  the `/workflow` original text, the `CreateWorkflow` success display, and the cases that should not match.
- CreateWorkflow attempt: a successful start, compile failure, no port, handler throw, parameter validation failure and cancellation all set
  `workflow_auto_attempt`, which appears together with `workflow_auto` on success; `permission_denied` and `tool_not_found` do not set it.
  History derivation recognizes a `completed` tool part (regardless of display), and a part in `error`, pending or running and a GUI-direct-start
  message do not match. End to end: one round each for a handler throw, parameter validation failure and compile failure; the next request after settlement carries the tag and writes the
  entry; not carried when the broker rejects; a subagent records only on its own session and the parent session does not carry it; a workflow child actor calling an unregistered
  CreateWorkflow does not set it.
- ToolSearch: a successful call (including no matching result) sets `tool_search_called` and a failure does not; history recognizes only a completed tool part,
  and both the canonical name and `LocalToolSearch` are covered. When the effective mode is native/local the matching tag is set, and when `enabled` is false it is not set.
  End to end: one round each for native and local, the first request carries the mode tag, requests after the search also carry `tool_search_called`, and it is written to the
  entry; off carries no tag; compact and goal completion check requests do not set the mode tag.
- BUA/CUA: when the trusted key is true the matching tag is set, and it is not recognized when the tool name is not `mcp__node_repl__js`; a result of `isError` also sets it.
  node-repl-host: the browser proxy records on receiving `list`, `execute` (including upstream `ok: false` and upstream disconnect), and an invalid token is not recorded;
  the CUA broker records on receiving a request (including a runtime throw, a result `isError`, a broker-side subagent rejection); result assembly writes only from facts
  the trusted key, and same-name keys the model wrote through `setResponseMeta`, `emitStructuredResult` or an embedded `_meta` are deleted; a cell
  that only mentions the runtime or only does the CUA bootstrap does not write. Real Worker: a result impersonated by a cell through `worker_threads` carries neither key. The old MCP tool recognizes only those registered with official certification, and sets the tag on success or failure; a third-party same-name
  server (`computer-use`, `computer_use`) does not set it; history derivation cannot derive these two tags. End to end: the next request after settlement carries the tag.
- Sites deployment: when the endpoint receives `POST /api/v1/sites/{siteId}/deployments` it calls back the observer of the session that token belongs to, whether the response is
  2xx or 409; other methods and paths do not call back. End to end: when the deployment request is rejected by upstream, later requests likewise carry
  `site_deploy` and it is written to the entry.
- Cold resume: only the entry, only history, and the union of both; written back when the union is larger than the entry; tags outside the vocabulary are ignored; when reading the entry
  throws, resume completes, the tags come from history and nothing is written back; when a new tag is set later it is merged back with the tags originally in the entry; when the read before writing still fails the write is skipped.
