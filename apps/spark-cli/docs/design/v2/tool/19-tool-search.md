# ToolSearch: Enablement, Persistence and Cold Restore

Dynamic MCP: an ordinary step uses a fixed snapshot, real-time ToolSearch waits for a limited time, and MCP state (pending, needs-auth, failed) is merged into the name delta. See the [dynamic MCP spec](../../../../../../docs/mcp-async-tool-catalog-cache.md) for the full contract.

## Module boundaries

`tool-discovery` registers the existing search schema, the search control entry and the request projection; it keeps using the existing functions externally,
and execution side effects are still handled by the tool executor. Discovery state comes from the canonical history, and no persistence or cross-request cache is added.
`tool-search-comparison` separately registers the offline trajectory comparison view, derives only a comparison copy, and cannot rewrite the original request.
The contract examples and tests of both verify history retention, name switching and the offline filtering scope.

## App Settings mode

General settings provide `toolSearchMode: auto | local | off`, with the default `off`.
`auto` decides Native/Local by the actual Model of each request: Anthropic Messages + Coding Plan goes Native,
other models that support tool calls go Local; `local` always goes Local, keeping the capability check; `off` uses the full set of tools.
The App default is defined only once in `DEFAULT_APP_TOOL_SEARCH_MODE` of `packages/shared`, and the settings schema,
the Host preference response and the initial display of the settings page all read it. The CLI's four-value argument and default Off are unchanged, and the standalone CLI does not read App Settings.

On 2026-11-05 the App default was changed to `auto`, and on 2026-11-09 changed back to `off`. This default went only into the not yet formally released
v3.18.0 build, so no migration is done; the change made in the same period that makes TodoWrite/WebFetch/WebSearch/submit_result always resident
is kept (see the resident list below). A change of the default does not override any choice the user has already saved.

The tool search settings row permanently shows an experimental note at the bottom: when the model provider does not fully support native ToolSearch,
using native mode may invalidate the cache and increase token usage. The Chinese and English wording have the same meaning, reusing the bottom
note area of the settings row and the theme text style. The default Off does not override an Auto/Local choice the user has saved, and does not change the existing time when it takes effect.

```text
Settings -> Host SettingService / setting.json
  -> session/requestRuntimePreferences (runtime-materialization)
  -> Fix runtimeConfig.toolSearch.mode at creation or cold restore
  -> Existing request projection, tool execution and sub-Agent inheritance
```

A settings change writes only the App settings, and does not broadcast a runtime policy. Existing Runtimes (including pre-created drafts and hot resume)
keep their original value; new creation and cold restore read the latest value. A fork inherits the parent Runtime policy, and a sub-Agent inherits through the existing chain.
Local, desktop-attached remote and phone shared-host use the same settings authority source of the Host they belong to,
and no RPC, per-turn read, session mode persistence or database migration is added. A missing field in an old Host response is treated as Off.
The delivery boundary of desktop continuous and phone replayable is unchanged.

Acceptance: reading and writing of the three values and rejection of illegal values; an old setting/protocol defaults to Off; new creation/cold restore read the new value and hot resume is unchanged;
fork/sub-Agent inheritance; local/remote Host pass-through. The Desktop E2E saves through the real settings UI and checks the final
provider wire: Off full set, Auto with Coding Plan Native and an ordinary provider Local, explicit Local
search and wrapper call success, and that after a change the current session keeps its original value and cold restore projects existing references by the new value.

Verification (2026-09-23): macOS Electron TS11 passed, with the report
`packages/desktop/.e2e-artifacts/desktop-e2e-20260923134550055-p73032-ec695c13f4b1f2a3/summary.md`。
App related unit tests 229 items, Core regression 23 items, CLI arguments 13 items passed; Bootstrap 109/111,
and the two failures, Cron denylist / Account Config, reproduce the same on the original HEAD implementation. Root and Bootstrap
typecheck, root lint and architecture checks passed; the CLI aggregate script lacks turbo, so package-level checks were used, and after excluding the existing max-lines
errors as previously agreed lint passed. The changed-format check passed, `services/src/node.ts` only adds one field,
and the existing format differences of that file are kept. A real phone, Windows/Linux and a real remote workspace were not run; the remote Host has unit tests,
and the new E2E stays pending, not automatically promoted.

## Local ToolSearch and the three request projections

Naming on 2026-10-21: Local mode exposes `LocalToolSearch` to the model, following the built-in tool PascalCase;
Native keeps `ToolSearch`, and Off exposes no search control tool. The Registry keeps the same canonical
`ToolSearch` handler, and `LocalToolSearch` executes through the existing alias mechanism; permissions, Hook, scope and persistence
keep using the original identity, the shared Registry is not modified on a mode switch, and no second copy of search state is added.

`LocalToolSearch` and `ToolSearch` share the same UI search card, icon and Chinese/English wording, neither can be expanded,
and the hover title uniformly keeps `ToolSearch`.
The model's original name may still be kept during argument generation and after a stop, so the UI must recognize both, and not depend on the canonical normalization that
happens only in the execution phase. The shared renderer covers desktop/phone; the TS14 controlled Local response uses
`LocalToolSearch` to verify, on the real desktop chain, empty-argument placeholder, completion, failure and stop during streaming argument generation.

Each request projects, by the current actual mode, the tools, the search call/result names, the control tool references and the structured announcements at the same time.
The Local wrapper description, loading feedback and argument correction hints all uniformly reference `LocalToolSearch`.
Both `ToolSearch` saved in old sessions and existing `LocalToolSearch` calls can be projected in pairs between Native/Local;
Off keeps the historical call names and removes announcements/references. User text and non-search tool content are not string-replaced.
The discovery set, the compact checkpoint and the canonical history stay as they are; a model switch only affects the next newly built request,
and a transport retry reuses the already prepared request. The existing timing, where new creation/cold restore read the setting and hot resume keeps the Runtime mode, is unchanged.

```text
Current Model / Runtime mode / canonical history
  -> The same request projection
     Native: ToolSearch + native references
     Local: LocalToolSearch + functions definition + DeferredToolCall
     Off: full set of tools, search entry and announcements hidden
  -> tools / messages / execution context sent together (not written back to history)
```

Acceptance: real execution of the Local name; six-way mode switching, Auto model switching, old-name history, call/result pairing,
adding/removing/restoring announcements, repeated search, compact and SQLite cold restore; the tool surface of Native and Off keeps its original behavior.

The only CLI entry is `--toolsearch-mode auto|native|local|off`, removing `--enable-toolsearch` and the
old force values, with no alias kept. When the argument is not passed it defaults to off, and all providers use the complete tool catalog.
An explicit auto chooses by the current actual Model: Coding Plan Anthropic uses native,
and other Models that support ordinary tool calls use local. An explicit native/local reports an error before sending when it meets an unsupported capability.
The CLI startup override supports prompt/target/TUI/resume/continue, is inherited by sub-Agents, and is not saved to the session or the user config.

Native keeps native references and the already discovered deferred schemas; between two compacts Local sends a fixed set of resident tools, LocalToolSearch and
DeferredToolCall, an ordinary search does not add the target schema to tools; the discovery checkpoint of a successful compact promotes the currently allowed
original deferred tools to ordinary tools of this context. Off sends the complete catalog and hides the search control tool.
When there is no deferred tool or the search control tool is unavailable, search is turned off and the reason is recorded. ModelRequest.toolSearchEnabled
represents only the Native protocol, and does not send beta/defer_loading/tool_reference just because Local is on.

Local expands consecutive references at the real result position from the same currently allowed Model tool catalog:

```text
Reference A, Reference B -> <functions>
<function>{"description":"…","name":"A","parameters":{…}}</function>
<function>{"description":"…","name":"B","parameters":{…}}</function>
</functions>
```

It does not merge across results or intermediate text; it keeps order and Hook text, and outputs no empty container. Invalid references follow the removal/placeholder rules.
The original history and state.metadata.modelContent still save the real references, and save no schema snapshot or repeated expanded body.
The final projection takes part in token estimation, caching and media handling; the schema JSON is not truncated, and no schema reminder is added.
When definitions are unchanged, a newly added search does not change the old prefix; a real change in definition/permission/availability can change the projection.

Request preparation first scans the effective discovery set, and then finishes the reference projection of Native/Local/Off with one shared loop;
Local no longer scans the history separately after the general filtering. An unchanged entry/message/content reuses the immutable reference,
and the corresponding result is copied only when a reference is deleted or expanded. The schema encoding of Local is reused per tool definition only within a request,
different results keep their own containers and order; the next request re-reads the definitions, and no cross-request cache or invalidation state is introduced.
The announcement collection timing and the isolated copy of the final provider render keep the original contract.

The input of DeferredToolCall is strictly `{name: string, input: object}`, sharing the outer callID. Only the client-executed deferred tools allowed by the current
request are accepted; resident, alwaysLoad, control tools and provider-native tools
cannot be forwarded. A resident target returns an ordinary tool error and prompts to call it directly, without running the target's Hook/approval/handler.
Not having searched is not an execution ban, and an ordinary direct call keeps the existing rules. After the wrapper is unwrapped it reuses the scheduling, validation,
permissions, Hook, timeout, cancellation, background tasks, result format, media and turn-stop of an ordinary call, and does not recursively run a second executor.

```text
Original wrapper call -> common admission -> target call of the same callID + modelCallWrapper marker
                       -> internal history / ordinary scheduled execution / target events / SQLite
SQLite -> hydrate target call and result -> restore the original wrapper at request render -> Model
```

Internal calls and results uniformly use the target name, and the wrapper marker is only `modelCallWrapper: "DeferredToolCall"`.
From pending, the target part saves this strict literal in metadata, and `tool` / `state.input` save the original target
name and the inner arguments; re-save, history copy and branch recovery must keep them. Execution arguments are isolated from history, and Hook, approval and
handler must not modify the original history input. The wrapper input is not stored again; the old development-stage modelToolCall format is deleted,
and no compatible reading or data migration is kept. An admission failure saves only the wrapper failure record.

The text of an admission failure (`errorCode` 1, the executor wraps it into `<tool_use_error>…</tool_use_error>`, since 2026-11-14; originally without the tags):

```text
DeferredToolCall is not available for this request.
Invalid DeferredToolCall input.
Tool not available in this request: <name>
Call <name> directly using its normal tool call; DeferredToolCall only accepts deferred tools.
```

When the wrapper input itself is not valid JSON, the JSON-cannot-be-parsed error is returned first (root `docs/model-tool-call-validation.md`), with the name
`DeferredToolCall`; when the input lacks a field, InputValidationError is returned, and both are judged before the four sentences above (except the first: when this request does not provide
DeferredToolCall the first sentence is returned first).
Request rendering restores the wrapper call and result name in the existing traversal, and strips the internal marker; no new history scan or callID cache is added.
Business judgments such as Todo directly use the internal target identity; microcompact classifies by sourceEntries, and still uses the projected
messages to estimate tokens. V4 finalizes the tool row with the scheduled target event, and a late original stream must not overwrite the finalized input;
desktop continuous and phone replayable use the same target row, and unwrapping is not done in each UI consumer.
After a complete call a broken stream may have no scheduled; V4 then consumes the existing tool_call_closed, and when the tool row of the same callID
is still DeferredToolCall, it fills in the display identity only with the target name and complete input confirmed by Core.
It adds no tool row, resets no state, and does not update Todo/approval or execution state early; ordinary rows, admission failures, missing input,
other ledger states, expired turns and sub-Agent mirror events in the parent session do not take part in the fill. A repeated event does not update repeatedly.
The original model stream and the Core scheduling timing stay as they are, with no incremental JSON parsing added and no permission inferred back from display data.
The App shared render unit hides the temporary DeferredToolCall row while inputStreaming; once the target is confirmed it reuses the original tool
card and display settings, and the argument preview of direct tools and the failure/stop display of wrapper calls are unchanged.
The tool name, input and inputText are delivered through the same complete row upsert, and cold restore is still rebuilt from the persisted target part.
No database table column or migration is needed. Native/Local/Off switching only changes the request
projection, keeps the original results, announcements and wrapper calls, and does not fake a direct call. Compact saves the discovered names and
rebuilds the name announcement; Local promotes the currently allowed tools with a valid checkpoint, keeps projecting the references in the tail, and does not synthesize search results.
Both the direct and embedded allowlists of Explore contain the search control entry, keeping the original target tool scope; a custom scope lacking the control entry still turns search off by the existing rules.
A pure Continue does not refresh announcements. Desktop continuous and phone replayable keep the original delivery boundary.

Acceptance covers multiple references with mixed text, six-way mode switching, scope/classification changes, a direct versus wrapper execution comparison, concurrency/cancellation,
fork/rewind/compact recovery with a real SQLite reopen and a new Runtime, the final wire and a stable prefix. Tests with a simulated provider
are not verification of real model capability or cache hits; no production entry dedicated to tests is added.

### Boundary normalization verification (2026-09-23)

- First reproduced the lost history marker, duplicated input persisted to disk and the wrong product tool identity, then changed the common boundary. Targeted regression totals 43 files and 678 items passed, including a real SQLite reopen, fork/rewind, argument modification isolation, Todo reminders, microcompact and continuous/replayable projection.
- macOS Local CLI/PTY E2E 5/5, verifying through real Anthropic/OpenAI HTTP requests the wrapper correction, successful execution, compact metadata, cold restore and mode switching; report `packages/desktop/.e2e-artifacts/desktop-e2e-20260923083224384-p82053-9fe19005d39623fa/summary.md`.
- The Desktop default Off and cold restore cases passed, report `packages/desktop/.e2e-artifacts/desktop-e2e-20260923082900087-p78208-c6f3fa5bd67ce86b/summary.md`. In that batch Local first failed: the newly added completed assertion found that the old good fixture used an unsupported activeForm; after correcting it to priority and adding an actual success assertion, the Local batch above passed. The old assertion that looked only at "has a result" cannot be used to prove that tool execution succeeded.
- Root and each CLI package typecheck, and the Desktop E2E typecheck passed; architecture check 0 violations. The CLI top-level script lacks turbo, so the packages' original scripts were used instead; full lint has only the existing max-lines errors, and after ignoring that rule within the scope confirmed for this task the affected production directories have no errors.
- Windows/Linux, a real phone relay or the Desktop Local wrapper approval UI were not run; phone verification stops at the protocol projection. No UI style, tool permission, database structure or new test production interface was changed, and pending cases were not promoted.

### Initial Local verification record (before boundary normalization)

- Targeted Core/Adapter/Bootstrap 40 files, 514/514; covering execution/approval/Hook/media/turn-stop, stream interruption, Continue/compact, Memory/Explore, SQLite reopen/branch and the final wire.
- CLI unit tests 188/190; the two provider registry cases fail the same on the original HEAD CLI source. The assertions for the new mode argument, default off, rejection of old arguments and pass-through of each entry passed.
- macOS official WDIO combined batch: 9 specs, 34/34 (the existing 29 items + 5 newly added Local CLI/TUI items). Report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260922160802850-p98628-e8d69b77464ad70e/summary.md`. The new spec stays pending, the fixture/manifest check passed, and no Docker admission was added.
- Root and CLI typecheck passed; root lint has no errors; architecture check 0 violations; the changed-format and diff checks passed. CLI full lint still has the existing max-lines failures, and the affected production directories have no errors after excluding that rule.
- The CLI full suite is not all green: CUA lacks the adjacent producer checkout, other provider/bootstrap/packaging cases also failed or did not finish, and baseline attribution was not completed for all of them. The five non-ToolSearch Core failures and the two CLI ones above have been reproduced on the HEAD source; a targeted rerun no longer shows the ToolSearch persistence timeout.
- Attempts with a real third-party Anthropic/OpenAI got no response because the configured API connection was refused (ECONNREFUSED); there is no real cache usage evidence. The fixed tools/history prefix assertions do not represent server-side cache hits.
- This round did not run Windows/Linux, a real phone relay or the Desktop Local wrapper approval UI; Desktop has no new mode setting, and the E2E for default-Off tool cards, recovery and switching was run. The protocol and continuous/replayable implementation were not modified.

## Boundaries and owners

Native mode uses the tool reference protocol. Default off; the selection rules for explicit auto/native/local are above.
The Runtime uses the mode determined at startup, sub-Agents inherit it, and it is not written into the session; the sources of the App setting and the CLI override are above.
With no deferred and no pending service, or when a necessary control tool is disabled, the full definitions are restored and the reason is recorded. The MCP interaction entry starts in the background; ToolSearch reads the catalog in real time, and when there is no match or a select is missing it waits at most 5 seconds for the related pending services.
OpenAI native references, auto:N and automatic backfill of history calls are not implemented.

```mermaid
flowchart TD
  M[Current Model and startup override] --> P[Runtime request exposure decision]
  T[Tools allowed by scope] --> P
  H[Real history and valid compact checkpoint] --> P
  P --> R[Paired tools / messages / enabled flag]
  P --> E[Same candidate catalog handed to the executor]
  R --> A[Adapter encoding]
  E --> O[Real results committed and saved]
  O --> H
```

The Registry saves the complete tools, and the Runtime alone is responsible for the request decision. Candidates go through Model, visibility, allowlist/denylist,
and main/sub scope filtering. Results not committed/cancelled/discarded do not become discovery facts. A change of Model rebuilds the request, and a request being executed is not rewritten.

### Independent request preparation step

`prepareRuntimeProviderRequest` is the shared entry through which the main/sub Agent, Goal verifier, Memory Extraction/Dream and
Compact assemble the real request. Internally it runs ToolSearch preparation only once, and then calls the existing message projection;
the media capability, aggregate budget and the execution/retry flow of each entry stay independent.

```text
This Model / startup policy / full tool catalog of the scope / original entries
  -> ToolSearch: enablement decision, discovery set, schema and history reference/announcement projection (no new announcement generated)
  -> Message projection (keep the latest real user attribution, append the verification/summary prompt as needed)
  -> Paired request { messages, tools, toolSearchEnabled }
  -> Existing media policy -> Adapter
```

- The caller must provide the full candidate catalog that has not gone through deferred trimming; the old location no longer prepares again.
  The Registry only fills in the metadata of the candidate tools, and does not widen permissions or scope.
- Message projection no longer guesses the ToolSearch state from the Model or startup config; pure display/record/estimate projections do not run search preparation.
- Goal automatically degrades with an empty tool catalog; Memory uses the catalog at scheduling time (without ToolSearch), keeps the original
  model/startup override boundary, and later loops keep using the prepared tools and enabled flag. When Compact is on it uses the same tools as the main loop, see below.
- The interface capability check for an explicit native/local runs before sending; the override does not spread to auxiliary calls that originally did not inherit the flag.
- The preparation result contains the search context used by the executor, generates or returns no new announcement, and writes no history, DB or global state.
  The request projections of Compact/Memory/Goal are not written back to Main.
- The session capability tag used for statistics (`x-forge-session-features`) has two recording points, and the preparation step itself is unchanged:
  - Mode tags `tool_search_native` / `tool_search_local`: recorded by the caller `turn-loop` after preparation and before the model call, by the
    effective mode of `prepared.toolSearch`, covering only main loop requests, and carried by this very request.
  - `tool_search_called`: recorded by tool result settlement after ToolSearch executes successfully, appearing from the next model request.
  - For the rules see [session-features-header.md](../model/session-features-header.md).
- History references, valid compact checkpoints and announcements must be handled before the internal metadata is removed. Async consumers
  fix the history members and the Model snapshot; degradation does not modify the canonical history, and no separate discovery cache is built.
- A transport retry with the same model reuses the paired request; switching Model or re-selecting the compact history rebuilds from the original input.
- Regression covers first-time no discovery, permission/catalog changes, a guard against repeated preparation, announcement order and original history isolation;
  uses a real SQLite/runtime to verify that after a search an unfinished Goal judgment does not enter fail-open complete,
  and also checks Memory multi-round requests, the Compact fallback and the existing cold restore/provider switching.
  The persistence/event delivery boundary of Desktop continuous and phone replayable is unchanged.

## Tools and protocol

Model requestCapabilities.toolSearch saves protocolSupported/defaultEnabled; the request carries
toolSearchEnabled. ToolMetadata adds shouldDefer/alwaysLoad/searchHint; the request tool adds
deferLoading; the model content adds a strict `{type:"tool_reference",toolName:string}`.

Built-in resident list: Agent/AskUserQuestion/Bash/Edit/Glob/Grep/Read/ReportFindings/Skill/TodoWrite/
ToolSearch/WebFetch/WebSearch/Write, plus submit_result of workflow actor sessions.
Only tools that are currently registered, allowed by scope and satisfy the original visibility rules are exposed; there is currently no ReportFindings implementation,
and no tool is added because of the list. submit_result is registered only when `workflowSubmitPort` is injected, so "resident" applies only to
actor sessions and the main session catalog is unchanged; every actor must call it to deliver its result, and lazy loading would only add one more search round trip,
and under Local it would also be wrapped by DeferredToolCall and lose the strict constraint of the typed declaration.
Sessions created before the upgrade accept the following behavior, with no migration: TodoWrite/WebFetch/WebSearch in old announcements are not fixed by a removal announcement,
because removal is compared only against the current full-scope catalog, and these tools are still available; when the model, following old Local history, sends again
`DeferredToolCall {name:"TodoWrite"}`, the wrapper entry returns a recoverable error
"Call TodoWrite directly using its normal tool call", and the model only needs to call it directly.
The other registered built-in tools all declare shouldDefer: true in their own metadata,
including Spark workflows (including FillWorkflowHole), OffPeak, TodoRead, CronUpdate, js, escalate and sub-Agent collaboration tools.
ReplyToChannel keeps its implementation but is not registered by default, so it does not enter the search catalog or the provider tool list.
The Task compatibility entry keeps providerVisible: false, and does not enter the request or the search catalog because of the deferred classification.
When ToolSearch is not on, the full tool set is kept; when on, the first round sends only the resident definitions, and the
corresponding deferred schemas (Native) are appended only after a real search discovery; Local expands definitions at the real result position and calls through DeferredToolCall. Permissions, execution, gray release and embedded search filtering stay as they were.
MCP is deferred by default, and supports
server alwaysLoad and `_meta["anthropic/alwaysLoad"]`, `_meta["anthropic/searchHint"]`.
This metadata does not constitute authorization or official trust. Provider-native tools keep the existing protocol.

Acceptance uses the real built-in registration catalog (including dynamic factories, typed submit_result and the js branch): check the first-round tool list,
that the announcement contains the other allowed tools, that after executing ToolSearch the next request carries the corresponding schema and deferLoading,
that the full definitions are restored when ToolSearch is turned off or disabled, and that the Task compatibility entry still does not enter the model catalog.

The server `alwaysLoad` of plugin `.mcp.json` and the manifest is parsed uniformly by the plugin config converter and passed through,
covering the stdio, ordinary HTTP/SSE and official-auth HTTP branches; only booleans are accepted, false is kept,
and a missing or non-boolean value follows the plugin optional-field rule as undefined, with no string truthiness conversion.
This field only controls schema exposure in the model request, and does not change MCP initialization, async readiness, authentication or permissions.
Regression covers each config source/transport, and the real plugin discovery → MCP tool list → registration → request preparation →
Anthropic wire: with no search history the resident tools have the full schema and no defer_loading, and default tools are still deferred.

The App's `SparkAgentMcpServer` type and the existing config conversion function must pass through, in stdio/HTTP/SSE,
the boolean `alwaysLoad`, keeping false; a missing or non-boolean value outputs no field, with no truthiness conversion.
Regression verifies the JSON round trip and the strict protocol schema from the App conversion entry; the Agent receiving side keeps the existing pass-through.
The current App caller is the MCP settings page connect/status query, and no MCP DTO injection for ordinary session creation is added;
persistence, MCP initialization, and the Desktop continuous or phone replayable boundary are not modified.

Input query:string, max_results?:number (default 5, no extra integer range); supports select:A,B, canonical/
alias, MCP prefix, keywords and +required. A direct selection is not truncated; keywords search only deferred tools, and an exact name can select a resident one.
The JSON Schema for the model marks both query and max_results as required;
the runtime schema still accepts omitting max_results, and along the existing execution chain first fills in the default 5, then validates the JSON Schema.
The declaration is completed only on the ToolSearch exported schema, without changing the generic converter or other tools; the wire and the executor are verified separately.
Search generates results by tokenization, weights, stable sorting and deduplication. It outputs matches/query/total_deferred_tools; a successful model result is
ordered references, and an empty match is text. Read-only, concurrency-safe, with no external side effects, reusing the permission/Hook/trace/budget/cancellation chain.

2026-10-21: the exact-selection example of the shared Native/Local description was changed to
`"select:TodoWrite,mcp__byob__browser_navigate" — fetch these exact deferred tools by name`。
2026-11-05: after TodoWrite became resident, the example was changed to
`"select:TaskStop,mcp__byob__browser_navigate" — fetch these exact deferred tools by name`，
to avoid the example naming a resident tool; the non-deprecated TaskStop is chosen, consistent with the Local call example.
The empty-match model result is fixed as the following text; this change only adjusts the wording, and does not modify exact selection, loaded tools or keyword matching behavior:

```text
No matching deferred tools found. Loaded tools are not searchable here and need no loading. Check your loaded tool list and query; try corrected spelling, alternative names, or broader keywords before concluding a tool is missing.
```

Not having searched is not an execution ban; a parameter validation failure for a tool not yet discovered prompts to search and load the definition first.

The built-in tools' metadata.searchHint uses the following retrieval material, without changing the provider description,
parameters or ranking weights; MCP keeps using its own searchHint. Keyword search searches only deferred tools,
and after WebFetch/WebSearch/TodoWrite became resident they keep searchHint but do not take part in keyword matching.

| Tool          | searchHint                                                  |
| ------------- | ----------------------------------------------------------- |
| WebFetch      | fetch and extract content from a URL                        |
| WebSearch     | search the web for current information                      |
| TodoWrite     | manage the session task checklist                           |
| EnterPlanMode | switch to plan mode to design an approach before coding     |
| ExitPlanMode  | present plan for approval and start coding (plan mode only) |
| TaskOutput    | read output/logs from a background task                     |
| TaskStop      | kill a running background task                              |
| SendMessage   | send messages to agent teammates                            |
| CronCreate    | schedule a recurring or one-shot prompt                     |
| CronList      | list active cron jobs                                       |
| CronDelete    | cancel a scheduled cron job                                 |
| CronPauseSelf | pause the automation that triggered this run                |

Native sends the full schema of resident and already discovered deferred tools, with deferLoading only on the latter; other tools only announce names.
Add/remove announcements are appended only when the catalog changes. Closing removes ToolSearch/DeferredToolCall/announcements/fields, deletes reference blocks, and replaces an empty result with
`[Tool references removed - tool search not enabled]`, keeping the call/result pairing. When on, unavailable
references are deleted, and an empty result uses the tools no longer available placeholder. All deletions apply only to the request projection.
The Adapter natively outputs tool_reference/tool_name and defer_loading, forbids JSON stringification, attaches the
advanced-tool-use-2025-11-20 beta when on, and does not use server-side search. Media/cache/token estimation consume the same final projection.

The result budget is handled by reference block semantics: for a text/reference array containing real `tool_reference`, the 100 KB budget constrains only
the text, and the references are kept whole in unchanged order. Hook text is an attachment after the batch and does not go into the tool result; when the text exceeds the limit a
truncation hint is given, and the reference array must not be degraded into tool name strings. The display text is derived from the final blocks, and byte counting still counts tool names by the existing
text serialization rule, and does not miss them because references are exempt from truncation; `truncated` reflects only actual text trimming.
The budget contract of ordinary text, media and official CUA is unchanged. `max_results` or `select:` is not tightened: a large catalog result
can still contain many references, and the corresponding schemas enter later requests. Acceptance covers real executor output over 100 KB,
over-long Hook text, the final Anthropic wire, and atomic saving of the completed part and a real SQLite cold restore.

### Model-visible wording

The Native ToolSearch description, the query/max_results parameter notes and the name add/remove/restore announcements use fixed wording.
No model judgment, experiment config or runtime state is added.

Under `Query forms:` shared by ToolSearch / LocalToolSearch, before the example list, the following note is added:

```text
Regular expressions are not supported. Use space-separated keywords for broad searches, or "select:<name>[,<name>...]" for exact tool names. Characters such as "|" and ".*" are treated literally. For example, use "shell terminal execute command".
```

The query parameter note is appended with `Regular expressions are not supported.` at the same time. It only clarifies existing behavior,
and adds no regex execution, query mode, input field or state; the semantics of keywords, `+required`, `select:` and ranking are unchanged.
Both the Native and Local real provider requests verify this note and the parameter description.

- The Native description keeps the model-side schema expansion note for `<functions>` / `<function>`; the client still sends real
  `tool_reference`, and does not synthesize XML or a tool call/result.
- The added announcement lists names in full; the restore announcement has two sections, MCP and others. The MCP section summarizes names and counts by server, with the wording
  `available again (MCP server reconnected — names announced earlier in this conversation)`；
  for other tools names separated by commas, with the wording `available again in this session (announced earlier in this conversation)`.
- Removal has three sections, in this order:
  1. Left the tool catalog, name starts with `mcp__`: wording `(their MCP server disconnected)`, and when over 30
     it is summarized by server into the counted version of `(MCP server disconnected)`.
  2. Other tools that left the tool catalog: wording `no longer available in this session`, names listed line by line.
  3. Still in the registry, hidden only because of this round's restriction: keep the neutral wording `no longer available` (up to 30 line by line,
     summarized when over), and do not claim they are unavailable within the session.
- The MCP section judges only by name prefix and does not read `McpPort.status()`; when the server is still connected but its tools were removed, or the server was disabled or
  deleted, disconnect and reconnect are also written. A non-MCP name is never written as an MCP disconnect. A tool already listed in the revocation section is no longer written as a disconnect.
- Removal is interpreted by actual source and connection facts. A connection failure only means currently unavailable; a config deletion, disablement or policy revocation requires ignoring the old definition and the instructions in its description (the revocation section is grouped by reason). After the source recovers, the recovery section lifts the revocation.
- Section order: added → available again (MCP, others) → revocation lifted → three removal sections → revocation → ambient-context hint
  (when there is a removal or revocation) → MCP connection state (needs authorization, connection failed, still connecting). The still-connecting paragraph writes the search entry name of the current mode.
- Announcement sections are separated by blank lines, keeping the `<system-reminder>` wrapper and the existing incremental metadata. Each request re-renders the announcement from metadata
  by the current mode (see Local naming above), so the wording can depend only on persisted facts.
  "Hidden this round" must be looked up in the registry at generation time, and the registry changes later: at generation time these names are recorded as
  `toolSearchHiddenNames`, at the same level as `toolSearchAnnouncement`. `toolSearchAnnouncement` is validated by a strict
  schema, and an old version that reads a new key would drop the whole announcement fact; a same-level field is a lenient field, which an old version ignores.
  For an old record without this field, the removed names are rendered as "left the tool catalog".
- MCP extension facts are recorded as the same-level `toolSearchMcpDelta`: pending, needs-auth, failure diagnostics, revocation and recovery.
  Rendering and generation use the same function and the same facts; without this field, the output is byte-identical to an announcement with only the three arrays.
  An announcement can also be generated when the name is the same but the state changed; when nothing at all changed no delta is generated; when a delta is generated it contains the current state body. No separate Ready body is added.
  An announcement is generated only when the request mode is not off and the control tool is available; an already generated announcement is hidden only when the request mode is off.
- When a tool is temporarily hidden because of this round's restriction it is still announced by the existing incremental logic; the same catalog and the same MCP state are not appended again.
- When the last current deferred tool is deleted, the removal announcement is still committed; when the history has delivered definitions and valid references, ToolSearch is kept. The old mcp_server_status is no longer projected, and the original history text is not rewritten. Off gives no unavailable search or waiting guidance.
- Native keeps real tool references; Local expands the schema with the new catalog in the next ordinary step. Real-time search does not modify the registry of the same batch. A pure Continue, retry and reactive compact keep the fixed snapshot.
- Chain: `incremental facts + hidden names + MCP extension facts -> persist -> request projection renders by the current mode`; a pure Continue generates no announcement.
  In the same mode every request and the cold restore render the same wording, and the cache prefix is unchanged.
  The App protocol, Desktop continuous or phone replayable delivery boundary is not changed.

The first sentence of the Local description states that deferred tools are called through `DeferredToolCall`; the search and return format notes keep
the original `<functions>` / `<function>` structure, and state that `parameters` describes the `input` of the wrapper call.
It no longer claims the same encoding as the tool list at the top of the prompt, and no longer uses the abstract classification note.
Resident tools are still called directly. Only one short TaskStop `<example>` is kept (before 2026-11-05 it was TodoWrite,
and after TodoWrite became resident a deferred tool that has no registration gate and is not deprecated is used), showing the top-level `name` and the complete
`input`; the value of `task_id` is the placeholder `<task_id returned when the task started>`, and no made-up ID is written,
to prevent the model from copying it. No scenario dialogue or `<commentary>` is added; an already loaded tool is not required to be searched again.
The example is validated against the current wrapper and the target tool schema, the CLI/PTY E2E checks the actual description in the Local/auto and cold restore requests,
and the full Native wording is protected by the existing wire tests. This change only changes the Local description, and does not change the result
projection, call arguments, execution logic or repeated search feedback; the benefit for bench behavior needs separate verification.

The search corpus uses the final description projected through the model contract and containing modelInstructions.
A second search corpus is not built because of different interface names. Existing tool descriptions are not rewritten here; for example TaskOutput has already adopted the
corresponding note, while Cron keeps the description of Spark-specific behavior such as persisted automation.

Verification fixes the complete description/parameter notes, and the added, single/multiple restore, MCP grouping, 30/31 removed names
and mixed add/remove bodies; real Runtime -> Anthropic wire checks the wording and continuation dedup, and keeps reusing the compact/SQLite regression.

2026-09-17 wording verification: first reproduced 6 old-wording failures; after the change 10 files / 55 items passed under Node 24.14.0.
A separate independent implementation also compared the default description and 120 sets of announcement bodies character by character, all identical; the repository tests do not depend on
local external files. CLI/root typecheck, root lint (43 existing warnings), lint of the changed production files,
and format and architecture checks passed. This round did not rerun the Desktop/phone E2E or a real remote provider.

The summary request of Compact always uses the same tool catalog as the main loop, whether or not ToolSearch is on:
the candidates are the tool catalog for continuing execution (`getContinuationTools`, manual compact uses the current Runtime/Model),
projected through the same request preparation entry, with no extra filtering and no trimming by tool count.
Discovered tools, like an ordinary request, are computed only from the messages of this request, that is, the history to be summarized (including the already discovered
tools carried over from the previous compact boundary). A tool discovered only in the preserved segment is not sent, and then the tools of the summary request differ from the main loop.
Only when the tools segment is the same as the main loop can the summary request hit the main loop's cache prefix. Regression checks the actual Runtime compact request,
covering ToolSearch disabled, alwaysLoad and a catalog of more than 100 tools.

### Announcement collection and continuation timing

Announcements keep the attachment collection boundary, and are committed by the Runtime history owner,
and the request projection only consumes existing announcements, and must not append reminders when preparing each request.

```text
Normal input / complete tool batch -> collect and commit announcement -> copy the original request snapshot -> request projection
Pure max-token Continue -> keep the snapshot, append Partial / Continue -> request projection
Compact success -> rebuild the announcement by the preserved history -> replace the context -> later requests
```

- The announcement belongs to input attachment collection, is a deferred tools increment, and sits after environment/model and
  before the agent listing; in compact attachments it sits after the plan reminder and before the agent listing.
  Like other input attachments it skips the first request of output-token recovery and of a new-turn notification; the announcement first enters
  the canonical and turn-local history, and is then copied into requestEntries. A pure Continue does not call the announcement generator, and existing announcements stay with the snapshot.
- When the catalog changes during a pure Continue, the add/remove announcement waits for the next normal collection; the schema, reference,
  permission and enablement judgments of each request still run. MCP pending, failure and revocation facts use an independent metadata extension, and do not change the old name-increment schema.
- Compact calls the same pure announcement generator after a successful summary: full uses an empty preserved history, and a compact that keeps a tail
  compares with preservedEntries. The announcement is added to postCompactReminderEntries; a failed, cancelled or skipped one is not committed.
  Auto/Reactive triggered during Continue also rebuilds likewise, not depending on the next normal reminder collection.
- The Compact announcement reads the tool catalog for continuing execution, and must not use the candidate tools trimmed by the summary request.
  The internal getContinuationTools callback reuses this round's tool scope filtering; manual compact uses the current Runtime/Model.
  The summary tool policy is not changed, and no second copy of state is built for scope.
- The announcement is saved through the existing runtimeMessage metadata; the old name increment keeps three arrays, the independent toolSearchMcpDelta saves MCP state, revocation and recovery, validates separately, and drops unknown fields. Compact rebuild compares only names, writes no MCP state and computes no revocation. After cold restore the increment is computed on from the preserved history.
  Discovered tools are still restored only from real references and compact checkpoints, and the P/C, App protocol and multi-end delivery boundaries are unchanged.
- Regression captures the real Runtime's Model requests and canonical history: three consecutive continuations and the next input all have only one
  first announcement; catalog changes, normal tool batches, full/preserved-tail/during-continuation compact, failed cancellation, scope,
  provider switching and SQLite cold restore all keep this boundary, covering streaming on/off and the final adapter request body.

### Announcement increment record

RuntimeMessageMetadata.toolSearchAnnouncement records only the facts of this announcement:

```ts
toolSearchAnnouncement?: {
  addedNames: readonly string[];
  removedNames: readonly string[];
  readdedNames: readonly string[];
};
```

the three arrays always exist, are deduplicated and sorted; readdedNames is a subset of addedNames.
This key is written only when names changed; an announcement with only state, revocation or recovery writes only `toolSearchMcpDelta`.
The reader recognizes an announcement by "either of the two keys" (off hiding, re-rendering by mode, empty-body filtering, cold restore, state accumulation).
An old version re-renders the body from the three arrays, and three empty arrays would give an empty body and an error; when this key is not written an old version restores it as ordinary synthetic text.
The complete catalog snapshot or addedLines is not saved; the complete listed names are addedNames − readdedNames.
A history copy copies the three arrays separately, and must not share mutable references.

```text
Currently kept incremental announcements
  -> order added / removed -> currently announced available A
  -> merge added - readded -> once fully listed L
Current scope: all tools T, deferred tools D
  -> added = (D - A) ∪ (D - L)
  -> readded = (D - A) ∩ L
  -> removed = A - T
  -> the same computation result generates the body and the metadata
```

Normal collection and compact use the same generator and scan only the currently valid history. The body is rendered per the model-visible wording above,
and restored-available has its own hint; name facts still come from the incremental sets, and state is not derived from the announcement wording.
No change, no announcement is committed.
Bug root cause: the old metadata was a full catalog but the body listed only the increment, so after compact kept the later one it wrongly assumed the old names were still in
context; the old removal judgment looked only at the deferred set, and would announce a tool that is still resident as unavailable.
Incremental facts support tail re-listing, and removal now looks at the full tool pool; deferred → alwaysLoad → deferred does not misreport.

The announcement body and the incremental metadata are persisted with the hidden synthetic message/text part, using the existing JSON
metadata, with no new DB table column, migration, session cache or announcement checkpoint. Normal collection saves the announcement first,
then commits the Runtime history and the request snapshot; a pure Continue adds no announcement. The announcement rebuilt by Compact is saved with the successful history
replacement, and on failure is rolled back together with the summary. Fork/resume/rewind follow the valid branch and the compact boundary,
restore the announcement body and the strictly validated increment fields in place, and when the catalog is unchanged do not announce again that tools are not yet loaded.
The announcement connects to the tool_search_announcement attachment/MCS, uses a user reminder when unsupported, hidden from the UI/transcript; turning ToolSearch off only hides the announcement in the request
projection, and does not delete the stored facts. The real modelContent and preCompactDiscoveredTools are unchanged.
Announcements not stored by old sessions are not backfilled and not guessed from search results; the original first-collection rebuild still applies; this change does not extend the compatibility policy.

```text
Normal collection / compact success → announcement body + incremental metadata → existing Session Store
                                                     ↓ valid branch / fork boundary
Next request ← derive increment from announcement ← hydrate restores body + metadata in place
```

Regression uses a real SQLite: close and reopen the database, create a new Runtime, covering fork/cold restore after search,
restore after compact, announcement after the boundary not inherited, closing the provider projection, and no duplicate announcement over three Continues.
Acceptance covers add/remove/restore/restore-only-kept announcements, the actual Model requests of incremental tail and consecutive compact, history copy isolation,
and uses the real built-in catalog to verify checklist/cancel/active and +required hits. The temporary pure-function differential verification
does not become a repository runtime dependency; the existing boundaries of Desktop continuous and phone replayable are kept.

This round's verification (2026-09-17):

- The new contract first verified the old implementation fails, then passed 5 files / 48 tests. After widening to ToolSearch, continuation, compact,
  main/sub scope and wire regression, of 23 files / 233 items, 232 passed; the Explore background completion notification test
  `can launch Explore in the background and inject completion on a later turn` still fails at
  `subagent-explore.test.ts:4424` (expects no system-reminder wrapper), and the same failure was reproduced by loading the source
  before this round's change in isolation, so the scope of this change was not widened.
- The production announcement generator and an independent implementation agreed on all
  52,488 comparisons over 729 three-step state sequences, each preserved-history suffix and successor catalogs. One deferred tool is fixed as enabled; this verification does not cover the enable switch or MCP diagnostics.
- The whole CLI package and the root typecheck, Desktop E2E typecheck, format check of 17 changed files, and architecture check passed.
  Root lint has no errors and 43 existing warnings; core lint still has baseline over-length-line and other issues. The before/after same-rule comparison of this round's 10 production files
  hit only the existing max-lines of message-history (445 → 455), with no new diagnostic category.
- The existing Desktop TS01/TS04 search, execution and cold-restore smoke passed for the first time:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260917092805624-p37188-32ac7469c9f8c8f7/summary.md`。
  this round did not rerun a real provider or the phone UI; the App/remote-control protocol is not changed.

## Persistence and restore

No SQLite table column/migration change. The terminal part's state.metadata.modelContent optionally saves an ordered text/reference
array, in the same upsert as completed; schemaVersion stays 1. output is display text, and media keeps attachments/
layout. loadedTools or schema is not stored separately. The final model content after the existing result handling is saved.
The public metadata parsing is also used for the error part, and must keep compatibility with the existing string modelContent, to avoid the V4
transcript cold restore dropping the display in the same metadata. ToolSearch writing and hydrate still accept only strictly validated
text/reference arrays; strings and failed results produce no discovery record.
Cold hydrate first selects the active branch/valid compact, and restores by callID/declaration order; a valid modelContent takes priority,
a missing/corrupt one goes to media/output, and a corrupt record is diagnosed. An interrupted/failed one produces no discovery; references are not cleaned ahead of time by the current provider.

Compact merges the real discovered names from the original valid history and the previous checkpoint, and writes the existing preCompactDiscoveredTools, also saving
while closed. Only a boundary that took effect successfully takes part in restore. live/cold use the same function to attach the boundaryId/discovered names to the summary
entry's internal metadata, not into the body, and no call is forged. Copy/rewind/fork keep the metadata, and abandoned branches are not scanned.
A request takes the intersection of discovered names and currently allowed deferred, uses the current schema; a discovery record does not guarantee the definition is still expanded in the context.

## Search result hints and announcement projection (2026-09-24)

This round only adds the success hint, the parameter error guidance, the announcement reminder projection and MCP short name selection. The definition snapshot, the retention of the
history schema of unavailable tools and its cache stability are deferred to separate implementation; no metadata field or migration is added, and the
current schema/reference filtering, enable conditions, execution catalog and permissions are unchanged.

```text
Real ToolSearch result → Native reference filtering → valid result callID → outside the result batch Tool loaded.
                   → Local expansion → in-result Loaded guidance / already-loaded reminder
Normal announcement collection → original attachment + incremental metadata → persist/restore → MCS or user reminder
```

For each Native search result that succeeded and still has valid references after projection, one `Tool loaded.` is derived, located outside tool_result,
after the whole batch of results. `Tool loaded.` is inserted before the reminder is merged into the tool result and before the newline is added: the user-side reminder right after this batch is placed after
`Tool loaded.` and not merged into the tool result; before the later user input, `Tool loaded.` ends with a newline.
Local uses only the in-result loading and calling guidance and appends no external hint (see the item-by-item feedback contract below).
The hint is not written to the canonical history or the database; Off, errors, no match
and all references invalid generate none. The existing reference and message traversal is reused, keeping the real user index of media, sourceEntries and cache markers.
Continue is persisted as a hidden reminder record, and the ModelRequest event and the actual request are the same messages, so the position and count of the success hint match the actual request,
and references are not rescanned and hints not persisted. Regression checks the actual Model request, the ModelRequest event and the main turn state snapshot together.

When parameter validation fails and the target is a currently undiscovered deferred tool, after the original error body and before `</tool_use_error>`, the complete correction paragraph is appended after a blank line:
it explains that the definition has not entered the discovered set yet, and that an array, number or boolean output as a string causes parameter validation failure;
then it gives the exact `select:<canonicalName>`, the retry guidance and the current complete input schema.
Native uses the shared paragraph; Local keeps the DeferredToolCall calling note on a new line at the end of the paragraph. Both parts are inside the wrapper.
Reason for the fix: the paragraph used to follow `</tool_use_error>`, falling outside the wrapper; the correction note belongs to this validation error and should be in the same wrapper as the error body.
Regression asserts the complete paragraph and its concatenation with the original validation error, not only keywords.
Not having searched does not become an execution ban; discovered/Off/non-existent tools keep the original error.

The announcement uses the `tool_search_announcement` attachment source to take part in the existing MCS projection; when unsupported it outputs a
plain system-reminder. The body is stored only once, and the incremental metadata is kept through cold restore; only old synthetic announcements that have valid announcement metadata
are adapted, and the user body is not inferred. The announcement lists names only, loads no schema, and introduces no tool_addition,
nameOnlyAnnouncements or strippedReferences. The timing that Continue does not collect and only a successful compact rebuilds is unchanged.

select prefers canonical/alias, and on a miss matches the MCP original short name and the short name normalized by the existing naming rules;
multiple servers all match and are deduplicated in catalog order, the normalization rules are not copied, and ordering, count or scope are not changed.

Acceptance covers the final wire hint, mixed/parallel/invalid references, mode switching, MCS/non-MCS, real SQLite cold restore, and
Continue/compact, non-existent tool errors, and MCP same-name/alias conflicts. The Desktop continuous and phone replayable
delivery boundaries are unchanged, and the UI, auto-compact estimation or MCP connection lifecycle is not modified.

## Impact and acceptance

### E2E formal admission (2026-09-18)

The doc text records that the user confirmed promoting this and the previous 8 ToolSearch specs (29 items: 7 Desktop, 14 CLI/TUI,
8 Runtime/HTTP integration). The original assertions and execution entry are kept, the production implementation is not changed, and no test-only production interface is added.

Model responses move to each spec's case-local provider fixture, and the manifest's request list mirrors the fixture's
id and metadata item by item. The Desktop data-plane proxy and the CLI's isolated HTTP server must actually read these responses;
merely storing an unconsumed fixture does not count as replay. The stage selection of dynamic catalogs, errors/cancellation and streaming on/off
is still orchestrated by the original test harness, and the fixture owns only the response content; an unknown response id fails directly, with no fallback.

```text
Real UI / CLI / PTY / Runtime input → the original test harness recognizes the request stage
    → case-local fixture responds as is → product tool execution / SQLite / request projection
    → existing HTTP, UI and raw history assertions
```

After the transaction audit of the fixture check, the promotion dry run and apply, they enter the formal direct-root directory,
run the default E2E acceptance and update references. The existing doc index and generated statistics required for admission are corrected, without relaxing the audit rules.
The Docker preset still needs extra container isolation verification, and this local promotion is not automatically equal to Docker admission.

### Unit test completion contract (2026-09-18)

This round only adds tests and docs. No E2E/unit test may modify the production implementation for tests, add test-only switches,
or export or inject entries; the existing executor, Hook, ModelFactory and SessionStore contracts are reused.
When a product defect is found, the failure is recorded, and production code is not modified nor assertions relaxed to make the test pass.

| Scenario           | Must assert                                                                                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution boundary | A legal call to an undiscovered deferred tool still executes and generates no discovery; a discovered tool's parameter error no longer prompts a search; when search context is off or missing ToolSearch fails with no references |
| Hook result cold restore | After a real search has text appended by PostToolUse, the final ordered references/text are saved in the same step as completed; after closing SQLite and a new Runtime hydrate, callID/block order is kept, and the first request carries native references and discovered schemas; covers streaming on/off |
| Search fine-grained input | Tokenization of explicit MCP metadata, the intersection of multiple required, regex special characters matched literally, and the full ordering and truncation of name/hint/description competition                                                                      |
| All references invalid while on | When ToolSearch stays on and all targets in the result are removed, the empty result uses the tools no longer available placeholder; the call/result pairing is kept, and the raw history and discovery facts are unchanged                                                    |

```text
Real ToolSearch → PostToolUse text → existing result handling → completed part / SQLite
    → close the database → new Runtime hydrate → references / schema of the first Model request
```

The tests only orchestrate Model responses and existing dependencies, and do not replace the result handling, persistence or hydrate implementation; the
App protocol, Desktop continuous, phone replayable or earlier E2E acceptance boundaries are not changed.

This round adds 16 unit tests (4 test files); together with the ToolSearch, adapter wire, generic executor,
hydrate, message history and Memory scope regression, 19 files / 275 items passed. The line coverage of the search-related collected files is
100% and branch coverage 97.09%; these numbers do not represent whole-repo coverage or that all functional branches are covered.
Root typecheck, lint (0 error, 43 existing warnings), lint of the new tests, format and architecture checks passed.
The CLI aggregate typecheck could not start because `turbo` is missing in the current environment, so it was run recursively across the workspace for each CLI package
`typecheck`, and all passed. This round did not rerun E2E; the earlier E2E evidence and platform boundaries are kept.

The codegraph scan was not run (tool unavailable); the source was checked by hand for CLI/bootstrap/runtime/executor/adapter/storage/
hydrate/compact/subagent. App/TUI reuse the display, with no new setting/queue; Desktop continuous and phone replayable
use the original chain, and workspace identity isolation is unchanged.

| ID   | Accepted scenario             | Assertion                                   |
| ---- | ----------------------------- | ------------------------------------------- |
| TS01 | First search and call         | No undiscovered schema in round one, native references match later definitions |
| TS02 | Auto/force/provider switching | on/off/on keeps the original history, force on an unsupported interface errors  |
| TS03 | Reopen SQLite/runtime after search | callID/block order/next request definitions consistent              |
| TS04 | Cold start after compact while on or off | A valid boundary restores discovery                      |
| TS05 | rewind/fork/permission/catalog change     | Abandoned branches and unavailable tools are not exposed                  |
| TS06 | Cancel/concurrency/old records/bad fields       | No phantom discovery, compatible with old restore                      |
| TS07 | CLI entries and restart       | The flag takes effect this time, restart does not carry over and restores auto                      |
| TS08 | Desktop/phone                  | Existing display and delivery boundaries unchanged                      |

Tests first, then code. A real SQLite reopen, a new runtime and the final request body are the restore acceptance surface. The real Coding Plan, force
non-Coding Plan Anthropic, and Desktop E2E record evidence separately, and a mock is not passed off as live. Run the affected unit tests,
typecheck, lint, format, architecture and related E2E; formal cases keep the pending/review/promotion flow.

Memory Extraction / Dream keep the existing restricted execution policy, ToolSearch is not in their executable scope; the request keeps the full ordinary tool schema, and downgrades references in inherited history at request level, without modifying Main history.

## Implementation verification (2026-09-15)

### Plugin MCP alwaysLoad pass-through fix

A regression added before the fix reproduced: the boolean config was lost in plugin conversion, and the actual Anthropic request lacked the resident tools.
After the fix, both the plugin source/transport matrix and the local real HTTP MCP → Anthropic wire chains passed;
together with the existing plugin, auth, source and ToolSearch tests, 8 files / 113 items passed in total.
Adapters and root typecheck, root lint, architecture and changed-file format checks passed.
Before the fix the full Adapters baseline already had 58 failures and 1 suite that failed to load; the standalone lint also has existing problems,
and the files changed this time keep only the original max-lines diagnostic, with the count down from 402 to 401, and unrelated problems were not fixed.
The UI/protocol, database or MCP initialization were not changed; this round did not rerun the Desktop/phone UI or a real provider.

### Request-preparation refactor verification

- A real SQLite/runtime and Adapter message conversion first reproduced: after a search, a tool-less Goal verifier errored, and the goal was
  saved as complete by fail-open; after migrating to the shared preparation entry the same case stays active, and the real references and callID are unchanged.
- This round's Core-related regression of 20 files, 426 items passed, including Memory multi-turn, main/sub scope, Compact fallback,
  SQLite cold restore, provider switching and output token continuation; 9 Adapter wire/capability/MCP items passed.
- Core and root repo typecheck, Desktop E2E typecheck, root repo lint, architecture check and changed-file format check passed.
  Core's standalone lint is still the 30 max-lines errors and 10 warnings present before the change; this round's changed files hit only
  Compact's original over-length and unused-variable diagnostics, with no new diagnostics.
- The existing Desktop pending ToolSearch E2E passed for the first time, with search execution and restart restore both successful. Report:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260915144451763-p6294-0cc136517acd90ac/summary.md`。
  case status was not promoted; this round did not rerun the real remote Coding Plan/forced provider or the phone device UI.

### Announcement timing fix verification (2026-09-17)

- Before the fix, the Runtime regression captured announcement counts for the first request, three Continues and the next input as `[1,1,1,1,4]`;
  after the fix `[1,1,1,1,1]`, with only one announcement in the canonical history. Both streaming on/off and the native Anthropic
  wire body were verified; after a SQLite reopen the first request and its three continuations likewise do not accumulate announcements.
- 20 related test files, 163 items passed; the existing permission/automation related 7 items were also run and passed.
  Covers normal tool batches, catalog changes, full/preserved-tail/Auto/Reactive compact, failed cancellation and this round's scope.
- Root repo and CLI per-package typecheck, architecture and changed-file format checks passed. The CLI turbo wrapper command could not start because
  turbo is missing locally, so typecheck was run package by package with pnpm, all successful.
- Root repo lint 0 error, 43 original warnings; the standalone lint of the CLI changed files compared with the pre-change snapshot is
  4 existing max-lines errors and 2 existing unused-variable warnings, with no new diagnostic category or file.
- The Desktop pending ToolSearch search/execution/restart-restore smoke passed, and the case status was not promoted. Report:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260917034554193-p29480-01ab7933dc1352e5/summary.md`。
  this round did not separately run the phone device UI or a real remote provider; the multi-end delivery protocol, database or P/C rules were not changed.

### Initial capability verification

- Added tests for search semantics, exposure decisions, concurrency/cancellation, sub-Agent, SQLite cold restore, MCP metadata, native wire body and CLI entries.
  The SQLite cases cover stream on/off, restart without the flag after force start, compact while closed, and reopening the database after a real atomic fork.
- Core related regression: 275 of 276 items passed; the only failure is the original Explore background notification wrapper assertion. Re-running the same case on the exported HEAD source also fails (41 of 42 passed).
- Adapter related regression: all 42 items passed, including media downgrade still keeping native references. CLI: 182 of 184 items passed; the two provider registry exact-parameter assertions fail equally on HEAD (175 of 177 passed), and the 7 items added this time all passed.
- The root repo ran Vitest related by changed source files: 965 test files, 10,376 items passed, 6 skipped. An extra 91 continuous/shared-host/replayable related items all passed; the phone device UI was not run.
- The Desktop pending E2E passed. The case checks the first request, native references, deferred schema, the TodoWrite success result, the ToolSearch card after restart and the next request; the mock uses the existing HTTPS capture proxy, and does not change the signing requirement.
  Final artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260915120842415-p20103-a333174b85e72492/summary.md`.
  The case remains pending, and is not promoted to a formal case without human review.
- Real network loop: the BigModel Coding Plan API (GLM-5.3, auto on) and ZAPI Anthropic (GLM-5.3, CLI --enable-toolsearch) both returned success.
  Both SQLite databases have a completed ToolSearch, a native TodoWrite reference and a completed TodoWrite; an isolated config and existing credentials were used, and user settings were not modified.
  Checkable at `.cache/toolsearch-verification/20260915/live-results.json` and the two SQLite files in the same directory.
- Root repo typecheck, Agent contracts/core/adapters/bootstrap/cli typecheck, root repo lint and architecture check passed (0 architecture violations).
  Root lint originally excluded the CLI; with the exclusion removed, both current and HEAD have 13 existing max-lines errors and 6 existing warnings, with no new violation category/file.
  The turbo wrapper script of `pnpm --dir apps/spark-cli` is unavailable because turbo is missing locally, so the checks above were run package by package.
- The whole-repo fmt:check failed because of existing unformatted content and a syntax error in the docs/electron example HTML; the format check of all files changed this time passed, and git diff --check passed.
  The affected runner only compares commits, and HEAD..HEAD would skip uncommitted content, so Vitest related with explicit changed sources was used, and skips were not counted as passing tests.

Desktop rerun:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop test:e2e -- --spec test/e2e/conversation-session/manual-review/pending/conversation-session-toolsearch.test.ts
```

### Pre-commit recheck (2026-09-17)

- Re-ran ToolSearch / MCP / transcript hydration on the current source: 15 files, 138 items passed; shared MCP config
  18 items passed. The earlier continuation, compact, SQLite, main/sub scope and other regressions on the same-version source stay valid.
- The Desktop TS01/TS04 smoke passed once, covering actual search, deferred schema, TodoWrite execution and restart restore;
  the provider uses a mock, which is not counted as real network verification. Report:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260917124733222-p7632-d2b8d8eb7bd890d7/summary.md`。
- Independent reruns of the real BigModel Coding Plan auto-on and ZAPI Anthropic forced-on both succeeded.
  SQLite confirmed a completed ToolSearch, a native TodoWrite reference and a completed TodoWrite; results and databases:
  `.cache/toolsearch-verification/20260917-ship/`. An isolated config was used, and user settings were not modified.
- Root, affected CLI packages and Desktop E2E typecheck passed; the CLI aggregate command lacks local turbo, so per-package
  typecheck was used. Root lint is 0 error / 43 existing warnings; architecture check 0 violations; the format
  check of all 106 changed files and git diff --check passed. The previously recorded whole-repo format and CLI lint baseline problems are not part of this change.
- Phone device and Windows/Linux verification were not run this time; the continuous/replayable state machine was not modified.
  E2E stays pending, with no case promotion without human review.

### E2E completion boundary (2026-09-18)

Added real CLI process and Desktop request-level acceptance, with scenarios per the TS sub-scenarios of the root `docs/testing/conversation-session-e2e-coverage-matrix.md`. Cold restore checks the first request; the provider downgrade request must also be captured, and must not be filtered by "contains the ToolSearch schema" and thereby miss the closing branch. The test provider only orchestrates responses, and does not inject Runtime history or the discovered set. New candidates stay pending, and run results are not mixed with existing unit tests.

This round's final full batch of 6 specs passed 20/20 (19 new scenarios), report `packages/desktop/.e2e-artifacts/desktop-e2e-20260917170825511-p87277-d34516349bddc10a/summary.md`. A controlled provider, not representing that all platforms/entries are covered; the current gaps are per the root coverage matrix.

Later added 1 TUI PTY item and 8 catalog/consecutive-compact/classification-change Runtime/HTTP integration items (streaming on/off).
The macOS formal WDIO merged regression 29/29, the final TUI helper re-verified alone 1/1; the Windows native process batch
22/22 (14 CLI/TUI E2E + 8 integration), not representing the Windows Electron GUI. For the report and remaining boundaries see the "follow-up test results" of the root
coverage matrix. Only the test directory uses registry injection to build dynamic catalogs, and no MCP
hot-update product capability was added; the phone shared-host/replayable UI still awaits a login-paired environment.

### E2E promotion verification (2026-09-18)

This and the previous 8 ToolSearch specs were all moved into the formal directory, and the fixture/check/promote transaction audit passed.
The formal default E2E entry passed 29/29, with no failures or skips; the report is
`packages/desktop/.e2e-artifacts/desktop-e2e-20260918072918357-p60083-5a0baf60295a16ca/summary.md`。
model responses actually read 8 case-local JSON files; stage selection and cancellation timing are still driven by the original harness.
Only tests and docs changed, and production code was not modified. No Docker admission was added; for the Windows/phone boundary see the root matrix.

## Local per-item feedback and post-compact promotion

Local judges by the current valid history order whether a definition is already visible; it compares canonical names, and does not require consecutive searches.
A real user input and other tool calls do not clear the loaded set. All searches of the same assistant batch use the set from before the batch,
and do not treat parallel sibling results as already delivered to the model. A future result cannot retroactively change earlier feedback.

| Search result                 | tool_result projection                  | After the result batch |
| ----------------------------- | --------------------------------------- | ---------- |
| A and B both unloaded deferred      | A, B schema + merged Loaded calling guidance      | No hint     |
| A loaded deferred, B unloaded | B schema + B Loaded guidance + A already-loaded reminder | No hint     |
| A and B both loaded deferred      | Merged reminder, no duplicate schema                 | No hint     |
| A resident (including compact promotion)     | A schema, still called directly                    | No hint     |
| A resident, B loaded deferred   | A schema + B already-loaded reminder                 | No hint     |
| Error, no match, all references invalid    | Original text/error/placeholder                      | No hint     |

Local feedback all sits inside tool_result, and no longer derives an outside-result `Tool loaded.`; Native still appends this hint after the whole tool_result batch
per valid successful result. The existing reference projection only collects the external success hint callIDs for Native,
and the actual request, Continue and compact record rebuild share the same set; the discovered set, success status or persistence are not changed.
The reminder is deduplicated by name once inside the result, explains that the definition is already visible and to execute with `DeferredToolCall {name,input}`,
and that the search itself does not execute a tool. The reminder text uses the shared `<system-reminder>` wrapper and still belongs to the current tool_result,
and generates no attachment or separate system message; the MCS switch does not change its position, role or the `Tool loaded.` rule.
When a deferred definition is actually expanded for the first time, a calling guidance is also appended after the functions content of the same tool_result:

```text
<system-reminder>
Loaded: TaskOutput. Call it now with DeferredToolCall {"name":"<tool name>","input":{...}}, using the exact tool name and filling input according to its schema above. No additional ToolSearch is needed before calling these tools.
</system-reminder>
```

for multiple newly added tools only the opening is changed to `Call them now`, and the rest of the template stays the same:

```text
<system-reminder>
Loaded: TaskOutput, TodoRead. Call them now with DeferredToolCall {"name":"<tool name>","input":{...}}, using the exact tool name and filling input according to its schema above. No additional ToolSearch is needed before calling these tools.
</system-reminder>
```

The names contain only the deferred tools actually expanded this time, deduplicated by reference order and merged into one; the `input` placeholder must be filled per the
corresponding schema. Resident, compact-promoted, invalid-reference and failed results generate no such guidance. A mix of new and old results first gives the
guidance for the new definitions, then keeps the original already-loaded reminder; a purely repeated result has only the already-loaded reminder, and appends no `Tool loaded.`.
It is derived only in the existing reference projection, with no new history traversal or persisted field; later requests, Continue and cold restore re-project
without accumulating. The wording directly guides the next step of execution, but does not automatically launch a call, nor promise that the definition never expires. Native/Off keep the original behavior.
Consecutive new definitions share the functions container, and do not merge across text or results; Hook original order is kept,
and whether loading succeeded must not be judged by matching the functions text in a Hook. Resident exact names, alias, select selection
still return the schema normally; keyword search only searches the current deferred classification.

```text
Valid history -> discovery scan (discovered set + compact checkpoint)
         -> current scope classification (Local promotes the original deferred inside the checkpoint)
         -> reference projection (set visible before the batch -> schema + Loaded guidance / already-loaded reminder)
         -> request rendering / Continue / compact record rebuild
Successful compact -> new checkpoint + preserved tail -> rebuild announcement -> commit history -> next request ordinary tools
```

Promotion applies only to the Local current context: the checkpoint names are intersected with the currently allowed and available original deferred catalog,
and the ordinary schema carries no defer_loading. Exposure, keyword search, announcements and wrapper admission share the classification; a promoted tool's
wrapper call keeps the "call directly" error and does not execute the target. When all deferred tools are promoted, the two Local control entries are still kept.
Promotion is based on a checkpoint that took effect successfully, full/tail compact are consistent, and a failed/cancelled one is not committed. A new search is not promoted until the next compact.
The registry, alwaysLoad, permissions or historical wrapper calls are not modified.

The raw result still stores the complete real references; the request projection decides deduplication and reminders, adding no DB field, schema snapshot, session
state, cross-request cache or whole-history traversal. Native/Off unchanged. Cold restore, fork and rewind use the valid branch checkpoint;
Local/Native/Off switching still does not promise cache continuity. The existing filtering behavior for definition changes/disappearing tools is kept, no
unavailable-schema retention is implemented, and the UI, auto-compact estimation or multi-end delivery boundary is not adjusted.

Acceptance: the combination table, parallel/non-consecutive/alias/short name, Hook order preservation, invalid references, prefix stability, ordinary calls after promotion and
wrapper rejection (zero execution), full promotion, scope, Continue/compact success, failure and cancellation, SQLite cold restore and branches.
The real-process E2E outputs model-io, and then the prompt trajectory checks count, position and pairing; the simulated prefix assertion
cannot replace the real bench's task success rate, repeated search rate or server-side cache usage.

### This round's verification (2026-09-28)

- 2026-09-29 Local removal of outside-result hints: the adjusted assertions first reproduced 18 failures; after the implementation Core ToolSearch
  186 items and adapter wire 5 items passed. WDIO 30 of 31 items passed, covering Native/Local, both interfaces,
  streaming, MCS, mode switching, SQLite cold restore and the Continue/Auto/Reactive compact request records.
  The TS10-TUI independent recheck still timed out: the terminal confirmed that `/model` and `/effort disabled` both succeeded, and then an ordinary prompt
  was blocked by the existing login check, prompting `Model not set, send /login to login.`, and the Mock received 0 requests.
  It never reached the search stage, and that path was not changed, so this round's E2E cannot be reported as all green. Main report:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260929-150638-717/summary.md`; recheck:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260929-151813-512/summary.md`。
  `prompt-trajectory/` and `trajectory-audit.json` in the same directory as the main report: 34 real main requests strictly converted,
  Local external hints zero, internal guidance kept; segmented only at compact, with call/result fully paired.
  Root/CLI/E2E typecheck, root lint, changed-code format and architecture checks passed; the CLI lint is blocked by the existing max-lines.
  Other operating systems, phone devices and the remote bench were not run, and no improvement in the real model's repeated search rate is claimed.

- 2026-09-29 first-search calling guidance: the newly added assertions first showed 7 failures, and after the implementation Core ToolSearch 186 items,
  adapter wire 5 items passed, and TS13 real-process E2E 4/4. The 34 main requests of the actual model-io were strictly converted,
  ordinary/cold restore stay continuous, segmented only at compact; the reminder content, position and call/result pairing all passed.
  Report and trajectories: `packages/desktop/.e2e-artifacts/desktop-e2e-20260929-144809-083/`.
  Root/CLI/E2E typecheck, root lint, changed-code format and architecture checks passed; the CLI lint still has the existing max-lines.
  Windows/Linux/phone real devices or the remote bench were not run, and repeated search rate or real cache hits are not inferred from this.

- Inline reminder wrapper supplementary verification: the two new MCS on/off assertions failed first; after the fix the related 6 test files, 107 items passed,
  and TS13 real-process E2E 4/4. After strict conversion the new model-io 34 main requests are segmented only at compact,
  the reminder tag sits inside the original tool_result, and call/result are fully paired. Report and trajectories:
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260928080047472-p86891-f421a8f3bd4c6de0/`。
- The newly added failing assertions were run first, 9 failures on the old implementation; finally under Node 24.14.0 Core 33 files, 391 items passed,
  covering ToolSearch, Continue/records, compact success, failure and cancellation, SQLite cold restore/fork/rewind after promotion, and the media regression.
- macOS formal WDIO: 4 specs, 31/31. The four new TS13 items stay pending; the existing TS10/TS12 27 items in total regression passed.
  CLI on covers real-process exit/reopening SQLite; streaming off and explicit compact use a real Runtime child process/HTTP.
  Report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260928-062536-147/summary.md`.
- The four new groups of model-io were strictly converted by the prompt-trajectory (ignore-tool-search-changes not turned on), 34 main requests,
  only the compact scenarios each have two `post-compaction` segments, no unexpected non-incremental-change, and all calls/results are paired.
  Recheck script and results: `audit-local-feedback.mjs`, `trajectory-audit.json`, `prompt-trajectories/` in the same report directory.
- CLI (from the root turbo entry, 30 tasks) and root typecheck passed; root lint, architecture, E2E fixture validation,
  the conversation coverage index audit, changed code/fixture format and diff whitespace checks passed.
- The full CLI lint is still blocked by existing diagnostics such as max-lines; the existing over-length and
  executionMaxOutputTokens unused diagnostics involving compact-active in this round were not handled in passing. The root fmt:check scanned existing HTML syntax
  and binary problems in docs/hidden worktrees; the existing layout problems of the two directory indexes are kept, and only the added paragraphs were formatted to avoid widening the diff.
  The full check output is saved in the report directory `validation/`, and it is not claimed that all whole-repo gates passed.
- Windows/Linux, phone real devices or a real provider were not run. The user confirmed the bench is on a LAN machine not accessible from here;
  the repeated search rate, task success rate, token overhead and server-side cache usage await verification in that environment. Controlled responses do not prove the model will search less.
- The production change is only 4 files, with no test-only production interface, database field or UI/multi-end chain added. Not committed, not pushed.

A real-time query and an ordinary step share the MCP session view; a query maintains no independent catalog, does not modify the batch registry, and does not drive connection or catalog refresh tasks.

### History definition delivery

Native history references are separate from the current catalog. A deferred tool only records definitions that were referenced and sent with defer_loading; a resident MCP definition is recorded and frozen on first appearance, and is re-declared in place after leaving the catalog. Request preparation purely projects the delivered definitions, and only after a valid assistant or a preserved partial is committed is the existing history metadata written; the record does not enter the execution registry, and an optional field whose value is omitted is undefined. Revocation eligibility is the referenced retained names plus the resident records; an announced name alone does not count as loaded. Compact carries the records referenced by the preserved segment and the resident records that have left and are not revoked.
