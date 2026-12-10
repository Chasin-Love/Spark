# Session creation business telemetry

## Scope

`session_create` counts, through `/api/v1/event/report`, formal sessions that a user draft or an automation actually newly created and whose first input was accepted.
A Group / Project click only determines the source; input typed directly in the default empty state has the source `session`.
Prewarm `createSession`, repeated clicks on new, unsent drafts, opening history, later turns, fork, subagent,
and automations reusing an existing session are all not counted. It is reported after the first ordinary input or a valid Goal command is accepted; failures are not reported.
An automation counts only when it actually creates a new Session and the first sendPrompt is accepted, without waiting for message_completion.

```text
Group / Project / 默认 Session 空态
    -> 草稿来源（首发前冻结）
    -> 预热 session 或 fallback createSession
    -> 首条输入 accepted
    -> session_create（按 workspace identity + session 去重）

Desktop IPlatformService -> IPC -> TelemetryCore -> /event/report
Mobile  IPlatformService -> 已配对 relay app payload -> Desktop Main -> TelemetryCore
Automation Host 新建 + 首发 accepted -> 严格 telemetry 消息 -> Desktop Main -> TelemetryCore
```

The event is fixed as `element_name=session_create`, `event_region=app`, `event_type=result`,
the top-level `talk_id` is the created session ID, and `message_id` is required, being the command ID of the first accepted input,
consistent with that turn's message_completion.message_id. Common user/device/version/marketing fields follow TelemetryCore.

| event_extra_detail field | Value |
| --- | --- |
| create_source | `group` / `project` / `session` / `automation_idle` / `automation_scheduled` |
| client_kind | `desktop` / `mobile` / `web`; mobile means the Web remote-control entry, and the device is not guessed from the UA |
| workspace_kind | `local` / `remote` |
| remote_kind | `ssh` / `wsl` / `docker` / `server` / empty string |

The workspace type reuses conversation telemetry: if either identity or remoteSessionId is non-empty it is
remote; remote_kind is extracted by `parseRemoteWorkspaceIdentity`, and an unknown identity stays remote.
Identity isolation uses `workspaceIdentity?.trim() || workspacePath`, and does not report the path, the raw identity or the remote address.

The sidebar Project is currently a workspace grouping with no separately persisted project ID. The CLI session table's
`project_id` does exist, but `projectIdFromDirectory` only lowercases the directory, replaces symbols and truncates to
80 characters; it is not an opaque ID, does not distinguish remote hosts with the same path, and may collide. The V4 create ACK does not expose it.
The Tab ID is a UI identity, and the Coding Plan's projectId is a billing project; neither is used for this field either.
This change adds or forges no project_id; project-level statistics first need a stable identity contract that is cross-platform and isolates remotes.

## Automation and idempotency contract (added 2026-09-15)

- create_source is extended with `automation_idle` / `automation_scheduled`. For idle, only `init`
  counts, while `bound-first-run` / `resume` do not; for scheduled, only the branch that does not pass `targetTaskId` and actually calls
  createTask counts. A message appended by a scheduled task whose prompt created and bound the original session does not count.
- Automation trigger ownership is decided by the current Host dispatch function; after sendPrompt is accepted it goes through strict
  Host → Main event forwarding. Main only validates/forwards and does not maintain Session state; the UI does not report again from subscriptions.
- The automation client_kind is desktop (the executing host), and does not infer on which device the task config was first created.
  The Host context uses the runtime environment's timezone/locale and leaves screenResolution empty, forging no screen size.
- TelemetryCore generates a UUIDv8-format event_id for session_create from the first 128 bits of the SHA-256 of `[版本命名空间, user_id, talk_id]` (version namespace, user_id, talk_id).
  The Session ID itself is a global UUID; source/device do not take part in the key,
  and the same user and Session keep the same ID across reports, retries and Core rebuilds. Other events still use random UUIDs.
- The event_id is for idempotent consumption on the server; this repo has no production receiver deduplication implementation, so end-to-end exactly-once is not claimed.
  Network failures keep using the existing bounded retry, and no persistent send queue is introduced. It is reported right after accepted, without depending on the completion event;
  message_id uses the first input command identity, which is already available at accepted, and is not the Assistant row ID.
- No change to scheduling, owner/lease, CLI admission or the desktop continuous / phone replayable recovery boundary.
- Tests: the real dispatch function covers idle init/bind/resume, cron create/bind original session, first-send rejected/pending;
  Host schema/message forwarding, event_id retry and multi-instance stability; the desktop E2E verifies the final event_id.

## Boundaries

The only source of truth for message_id is the input command: the UI ordinary/prewarm/Goal first send uses the accepted ACK.commandId,
createSession(firstInput) uses that create command's ACK.commandId; when the first send comes separately after an empty createSession,
it uses the commandId of sendText/Goal, and must not misuse the empty create command. A user-confirmed resend after recovery uses the new ACK's
commandId. Automation uses the traceId of the actual sendPrompt (runId for cron, task.traceId for idle init).
The strict forwarding schemas of the phone and Host both require a non-empty messageId; no second set of IDs is added, and nothing is looked up backwards from the completion message.
The event_id stays idempotent only by user and Session, and message_id is not added to the idempotency key of the create event.

```text
首发命令 ID -> accepted ACK -> session_create.message_id
          \-> 后续完成事实 -> message_completion.message_id（同一值）
```

A user draft is reported by the initiating UI, and an automation creation is reported by the dispatching Host; Desktop does not report again from the phone/desktop subscription stream.
The phone only passes through the strict schema of this event, and does not enable other existing desktop-only conversation events.
Main does not store session, queue, owner or deduplication business state; it uses the existing paired connection and TelemetryCore.
The command, snapshot and recovery behavior of Desktop continuous and Mobile replayable is unchanged,
and workspaceIdentity/remoteSessionId keep being passed along the original attachment.

Deduplication keeps the latest 4096 workspace/session combinations of the current Renderer, covering repeated create callbacks/multiple panes;
it does not claim exactly-once in cases of a crash or a lost ACK on disconnect.
Telemetry is a side path that blocks neither navigation nor sending, and does not turn a report failure into a create failure.

## Verification

- Unit tests: three sources; local/SSH/WSL/Docker/server/unknown identity; mobile+SSH;
  a repeated callback for the same session counts only once, the same path with different remote identities is isolated; no project_id/path leak.
- Unit tests: setting/relocation of the draft source; the phone schema rejects other events/extra fields; host forwarding.
- Pending E2E: prewarm has zero events, the first send has one event with talk_id, follow-up sends and reopening history add no events;
  the Group/Project source is verified through the real UI create entry.
- `pnpm typecheck`、`pnpm lint`、`pnpm --filter @spark/desktop typecheck:e2e`。

### 2026-09-15 Verification record

- macOS Electron + case-local model replay passes: the final
  `/event/report` request body of the three entries Project / Group / direct first send after refresh, zero prewarm reports, and no duplicates for follow-up sends and reopening history.
  Run：`desktop-e2e-20260915062832206-p33122-e75382b73612e1b7`。
- Full-repo typecheck, E2E typecheck, lint (0 errors) and architecture check pass.
- 8 related unit test files with 173 tests in total pass, including Goal accepted/rejected and report-failure isolation.
- The phone strict schema and Desktop Main forwarding are covered by unit tests; real phone devices, SSH/WSL/Docker
  real devices and Windows/Linux UI are not yet accepted, and are not counted as a passed cross-platform E2E.
- The full-repo conversation coverage audit does not pass: the baseline already has D19/I74/I75 reference errors, and the statistics
  and three generated documents are stale; this change's pending fixture metadata has 0 rejected.
- The E2E stays pending, with no manual review / promotion.

### Supplementary verification for automation and event_id

- 11 related unit test files with 137 tests in total pass; full-repo typecheck, E2E typecheck, lint
  (43 existing warnings, 0 errors) and architecture:check (0 violations) pass.
- The E2E for the creation through three entries and the final UUIDv8 event_id passes:
  the create event case of `desktop-e2e-20260915070847887-p40115-4254803e37acd6f0`.
- The full-chain E2E of running right after a UI-created scheduled task, Host → Main → `/event/report`, passes:
  `desktop-e2e-20260915071458180-p44110-b9e884f38651cbd9`, with assertions on the automation_scheduled source,
  talk_id and the stable event_id; the fixture checks of both cases pass.
- Idle init/bind/resume, cron targetTaskId append, and first-send failure/waiting are verified by isolated tests of the production dispatch function;
  they are not counted as idle/remote/real phone device E2E. Production receiver event_id deduplication is not verified.
- The full-repo typecheck outputs Host build artifacts and cannot run in parallel with Electron packaging/running; the final automation
  E2E this time was rebuilt and run after typecheck finished. The account mock is explicitly isolated, and the form explicitly selects the case replay model.

### Supplementary verification for message_id

- 8 related unit test files with 110 tests in total pass, including ordinary/prewarm/Goal, send after an empty create, confirmed resend after recovery,
  idle/scheduled first-send IDs, the phone/Host required schema and forwarding; event_id does not change with message_id.
- The three-entry E2E passes: `desktop-e2e-20260915072807214-p50394-fa16c0175fef4bc5`.
  Round by round it confirms the create and completion events have equal message_id; the Group association assertion completes before refresh,
  to avoid misjudging an async report unfinished at refresh time as an ID mismatch.
- The scheduled task E2E passes: the automation-run-title-stable case of `desktop-e2e-20260915072551534-p48619-f5fdee3f954ae066`,
  where the message_id of the two final HTTP events matches the runId.
- Full-repo typecheck, E2E typecheck, lint (43 warnings, 0 errors) and architecture check pass.
  Both fixture checks pass. The real phone and remote device verification status follows the previous section, and no new real-device coverage is claimed.
