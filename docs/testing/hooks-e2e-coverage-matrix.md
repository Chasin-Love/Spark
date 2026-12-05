# Hooks E2E Coverage Matrix

## Feature Summary

| Field                 | Value                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Change                | Give the existing 7 Hooks events a complete configurable, executable, observable, and regressable lifecycle |
| User-visible surfaces | Settings > Hooks; conversation runtime; plugin hooks as read-only source |
| Existing docs         | `docs/hooks-runtime-contract.md`、`docs/hooks-implementation-analysis.md`、`docs/plugin-hooks-compat.md` |
| Existing owners       | Agent HookRunner/configured runner；HooksService；HooksSection；plugin protocol                          |
| Out of scope          | New events; prompt/agent/http; `if`, `once`, `asyncRewake`; legacy implicit execution |

## Clarification Log

| Round | Question                               | User answer                                                                                 | Boundary fixed                                   | Follow-up needed |
| ----- | -------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------- |
| 1     | Whether to extend to all hook event types this round | "Currently only these 7 existing hooks are supported" (「目前只支持这 7 个已有的 hook」) | Cover only the 7 existing events | no |
| 1     | Whether to verify event by event and add an overall E2E lifecycle | "Make sure these 7 hooks all work, test them one by one, and add an e2e case lifecycle test for the hook capability as a whole" (「确保这 7 个 hook 都是能用的，挨个测试，对 hook 整体的能力添加一个 e2e case lifecycle 测试」) | 7 focused contract cases + 1 window-level combined case | no |
| 0     | How the settings page and sources are handled | Implement per the confirmed scheme | `.spark` editable, plugin read-only, legacy explicitly imported | no |

## Domain Scope

| Domain                   | Include?            | Reason                                                            | Primary sources                                               |
| ------------------------ | ------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Agent runtime/config     | yes | Decides whether a Hook really executes and affects turn/tool | `apps/spark-cli/packages/{contracts,core,adapters,bootstrap}` |
| Permission/tool          | yes | 4 tool events span validation, permission, success/failure | `apps/spark-cli/packages/core/src/tool/executor` |
| Conversation/session     | yes | SessionStart, UserPromptSubmit, Stop sit in the turn lifecycle | `apps/spark-cli/packages/core/src/runtime` |
| Settings UI/source       | yes | Users need to configure `.spark` and view plugin hooks | `packages/{services,ui}` |
| Mobile remote/replayable | representative only | Hooks execute in the shared Agent runtime without changing stream/snapshot/queue semantics | architecture invariant |

## State Owners

| State / fact              | Authority                            | Mirrors / caches         | Evidence                              |
| ------------------------- | ------------------------------------ | ------------------------ | ------------------------------------- |
| Current session's Hook configuration | Agent runtime snapshot | Settings UI file view | runtime Hook events, Hook trace file |
| `.spark` Hook configuration | user config file; project shows edit only | hooksStore | file round-trip, service/runtime test |
| plugin Hook effective state | Agent plugin resolver | pluginManagementStore | `plugins/list` payload, runtime trace |
| Hook execution result | HookRunner + event-specific consumer | session event projection | tool result/model request/trace file |

## Dimensions And Pruning

| Dimension      | Values                     | Decision                                                       | Reason                            |
| -------------- | -------------------------- | -------------------------------------------------------------- | --------------------------------- |
| Event          | 7 existing events          | accepted all                                                   | User explicitly required each to work |
| Hook source    | user/project/plugin/legacy | user+plugin runtime; project/legacy do not execute             | Prevents silent execution of arbitrary workspace commands |
| Hook type      | process/command            | accepted                                                       | Types the current runtime already has |
| Execution mode | process/command sync/async | E2E covers real argv, shell, and fire-and-forget paths respectively | Executor capability must have window-level evidence |
| Client         | desktop/mobile Web         | E2E represents desktop-continuous; shared UI gets responsive/type tests | Does not change mobile replayable business state |
| Platform       | macOS/Linux/Windows        | argv/shell covered by ExecutionPort unit tests; macOS and Linux Docker run E2E | Still cannot prove Windows |
| Provider       | case-local DeepSeek replay | accepted representative                                        | Hook semantics are provider-independent |

Pruning:

- No Cartesian product of the 7 events with all tool names, modes, providers, themes, locales.
- E2E uses one Node recorder: `process` covers the 7 events; `command` sync/async represent the shell and
  fire-and-forget paths respectively; not expanded into repeated combinations of 7 events x 3 execution modes.
- `PreToolUse` and `PermissionRequest` use a success tool needing approval; `PostToolUseFailure` uses a deterministically failing tool.
- plugin display and legacy import are proven by settings-page/service focused tests; the overall lifecycle E2E focuses on the runtime closed loop.
- Phone Web reuses the same HooksSection and Agent runtime, adds no separate runtime, and does not change
  the `desktop-continuous` / `web-remote-replayable` boundary.

## Accepted Cases

| Case ID  | Setup                                                                                           | Action                      | Assertions                                                                                          | Evidence                                                     | Status  |
| -------- | ----------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------- |
| HK-01    | SessionStart process hook | Create new session and first send | hook runs only once; source/stdin/context correct | `hooks-seven-events.test.ts`, `runtime-hooks.test.ts` | covered |
| HK-02    | UserPromptSubmit process hook | Submit prompt | prompt fields correct; block/context effective | `hooks-seven-events.test.ts`, `runtime-hooks.test.ts` | covered |
| HK-03    | PreToolUse process hook | Model calls tool | matcher, updatedInput/deny/context effective; deny early-return still preserves context | `hooks-seven-events.test.ts`, `tool-executor-trace.test.ts` | covered |
| HK-04    | PermissionRequest process hook | ask permission tool | hook allow/deny/modify replaces broker | `hooks-seven-events.test.ts`, `tool-executor-trace.test.ts` | covered |
| HK-05    | PostToolUse process hook | tool succeeds | `tool_response` is the complete output; context enters the next request | `hooks-seven-events.test.ts`, `tool-executor-trace.test.ts` | covered |
| HK-06    | PostToolUseFailure process hook | tool throws | string error/is_interrupt; recovery context effective | `hooks-seven-events.test.ts` | covered |
| HK-07    | Stop process hook | final assistant about to end | transcript/last message correct; block can continue the run, at most 3 consecutive times | `hooks-seven-events.test.ts`, `runtime-hooks.test.ts` | covered |
| HK-LC-01 | Isolated user config with 7-event process hooks plus sync/async command; provider fixes the modify, approve, succeed, fail chains | First send from UI and wait for the final marker | 7 events, three execution modes, compat stdin, Pre/Permission two-level input modification, allow, success/failure context, and final idle | desktop UI + runtime file + isolated/default replay requests | covered |
| HK-EF-01 | PreToolUse denies by input, returns illegal updatedInput, requires PermissionRequest deny, in sequence | provider triggers three Writes in a row | no handler executed; each early-failed Pre context attaches after the batch; PermissionRequest only fires on the ask path | desktop runtime file + provider-visible tool results | covered |
| HK-ST-01 | Stop blocks every time; fixture provides only the initial response and three continuation responses | Send Stop cap marker | Stop executes 4 times but only continues 3 times; the 4th context enters no new request; final response and idle correct | request count + trace + desktop UI | covered |
| HK-UP-01 | Same UserPromptSubmit configured with sync process block and async command block | Send prompt block marker | sync block finishes before the model; async command starts/completes but its output does not change the current boundary | zero main request + trace + desktop UI | covered |

Additional regression boundaries:

- `command async:true` must return immediately, ignore background decisions, and on caller cancellation terminate execution and record
  `outcome: "cancelled"`。
- `PermissionRequest` verifies deny and allow + `updatedInput`/`updatedPermissions` mapping separately.
- After a plugin is explicitly disabled, runtime hooks are empty; plugin details stay in `plugins/list` for the settings page's read-only display of the disabled state.

## Full-chain Hooks Suite

Formal spec:

`packages/desktop/test/e2e/conversation-session/hooks/conversation-session-hooks-lifecycle.test.ts`

Case-local artifacts：

- Provider fixture：
  `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-hooks-lifecycle.json`
- Manifest：
  `packages/desktop/test/e2e/fixtures/cases/conversation-session/conversation-session-hooks-lifecycle.json`
- File fixture: WDIO writes hooks into the isolated HOME's user `~/.spark/cli/config.json`; the spec writes the Node recorder/trace in the default
  workspace, and after completion restores the user config and deletes workspace artifacts.
- Timing: `fast-text`. Hook running and file assertions do not depend on SSE cadence.

This suite's setup/action/assert:

1. Setup: all 7 events point to the same `process` recorder; SessionStart/UserPromptSubmit additionally attach sync and
   async `command`. The recorder appends compat stdin, executor, phase, and transcript-readable content to the trace.
2. Action: run the four new sessions in order: full-chain, early-failure, Stop cap, and prompt block.
3. Assert：
   - Settings page Hooks navigation reachable; all 7 configured events render as configuration rows.
   - All 7 events present in the process trace; SessionStart/UserPromptSubmit/Stop once each.
   - Pre/Permission/Post success chain shares the same tool use; the final input after two-level modification enters the handler,
     and PostToolUse has the complete `tool_response`.
   - The failure chain produces PostToolUseFailure, error is a string, and recovery context enters the next request.
   - The three pre-handler failure exits (Pre deny, illegal updatedInput, Permission deny) all preserve context.
   - Stop continues at most three consecutive times; the 4th still executes the Hook but does not start a 5th provider request.
   - Sync command really executes through the shell; async command output after completion does not change the already-continued event.
   - Each case's final UI returns to idle; cases needing the model show the final marker.

## Lifecycle Decision

- `manual-review/pending`: not used. The 7 events and their effects are explicitly confirmed by the user, so directly write formal
  deterministic replay case。
- `e2e:promote`: not used; the case is not a live probe awaiting manual judgment.
- `e2e:fixture:check`: must run.
- isolated case-local replay: must run, proving independence from the legacy shared provider fixture.
- default replay: must run.
- Docker: first prove with a single-spec replay-isolated run; only after passing may it be added via `e2e:docker:admit` to the
  conversation preset。
- Wrap-up gates: `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck`, `pnpm lint`.

## Verification Record

2026-07-13 full-chain suite：

- `e2e:fixture:check`: passed, 15 case-local fixtures.
- isolated case-local replay：4 cases / 4 passing；artifact
  `desktop-e2e-20260713-110936-723`。
- default replay：4 cases / 4 passing；artifact `desktop-e2e-20260713-111026-804`。
- Docker single-spec replay-isolated: 4 cases / 4 passing in a Linux/amd64 offline container; artifact
  `desktop-e2e-20260713-111159-34015`。
- focused core: 3 files / 64 tests, covering the seven-event contract, runtime Stop cap, tool execution trace,
  Permission/updatedInput/early-failure context.
- settings/service: 2 files / 10 tests, covering save, enable/disable, workspace identity, compat import, plugin
  group display, and command async/shell round trips.
- Static gates: `typecheck:e2e`, root `pnpm typecheck`, `pnpm lint` all pass; lint has 0 errors.

The following is the historical baseline before the full-chain suite expansion, not completion evidence for HK-EF-01, HK-ST-01, HK-UP-01;
new cases must append independent replay records after implementation.

- `e2e:fixture:check`: passed.
- isolated case-local replay: passed, 1 case / 1 assertion group; artifact
  `desktop-e2e-20260710-061853-992`。
- default replay: passed, manifest auto-resolves common + case-local fixtures; artifact
  `desktop-e2e-20260710-061945-862`。
- Docker single-spec replay-isolated: passed, 1 case / 1 passing in a Linux/amd64 offline container; artifact
  `desktop-e2e-20260710-062035-75778`。
- focused core: 4 files / 62 tests, covering the 7-event parameterized contract, matcher, disabling, diagnostic stdout, async cancellation,
  PermissionRequest deny/modify, PreToolUse deny context, and the Stop consecutive-continuation cap.
- settings/service: 4 files / 23 tests, covering persistence toggle, source fidelity, `statusMessage` editing,
  legacy import, and plugin read-only display.
- All three WDIO runs showed a ContextId-destroyed warning during Electron teardown after test completion; exit code still 0,
  all Hook lifecycle assertions completed, and the warning is recorded as an E2E harness cleanup issue, not counted as a Hook failure.
