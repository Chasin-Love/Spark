# Permission Broker Design v2

## Background

The early permission layer could already judge one tool call as `allow`, `ask` or `deny`, but `ask` could only produce a `permission_requested` event and then treated the tool as rejected. The current check confirms this gap has landed: core hands `ask` to `PermissionBrokerPort` to wait for the client's choice, and continues or terminates tool execution according to `allow`, `modify`, `deny`, `escalate`.

The first version of permission memory supports only project-level rules. The user side exposes only:

- `Allow once`: this tool call passes, and no rule is written.
- `Always allow in this project`: written into the current project's permission ruleset, and later calls hitting the rule in the same project pass directly.
- `Deny`: this call is rejected, and no rule is written.

The first version does no session-level or global-level persistence, and does not show a scope list in the approval UI. If user/global settings are to be supported later, a new destination can be added without changing the `Allow once` semantics.

v2 explicitly splits `PermissionService` and `PermissionBroker`:

- `PermissionService` only does synchronous policy judgment: based on mode, tool capability, allow/deny rules, risk level and side-effect scope it returns `allow`, `ask`, `deny`.
- `PermissionBroker` only handles asynchronous client negotiation: it publishes an `ask` request to the client, waits for `allow`, `deny` or `modify`, and supports cancellation, timeout and observable events.
- The `edit` permission mode is a narrow automation variant of `build`: project deny/ask, project allow and allowedTools are still handled by the existing priority; if the tool capability declares `permission: "edit"` and the side-effect scope is `workspace`, the synchronous judgment is directly `allow`; other operations fall back to the `build` policy.

## Current implementation check

Time of this check: 2026-05-08. The following main lines are already implemented, and should not be built again as a "broker to be implemented":

- Contract: `packages/contracts/src/interfaces/permission.port.ts` defines `PermissionBrokerPort`, `PermissionBrokerRequest`, `PermissionBrokerResult`, the project-level `PermissionUpdate` and `PermissionRuleset`.
- Core service: `packages/core/src/permission/service.ts` is responsible for the synchronous `allow` / `ask` / `deny` judgment, and supports project `allow` / `ask` / `deny` rule matching.
- Core broker: `packages/core/src/permission/broker.ts` provides the default fail-closed `DenyPermissionBroker` and the inspectable, manually resolvable `ManualPermissionBroker`, covering pending, timeout and abort cleanup.
- Tool executor: `packages/core/src/tool/executor.ts` publishes `permission_requested` on `ask`, waits for the broker or the `PermissionRequest` hook, publishes `permission_resolved`, and supports `allow` execution, `modify` replacing the whole input, `deny` structured failure, `escalate` failure, and `permissionUpdates` writing into the project permission ruleset.
- Runtime/TUI: `packages/core/src/runtime/agent-runtime.ts` injects the broker into the executor; `packages/tui/src/app-permission.ts` uses a queued approval UI, supporting `Allow once`, `Always allow in this project`, `Deny`, and reuses the same broker channel for `AskUserQuestion` to show clarification questions. When mounted, the TUI registers the approval entry through `registerPermissionRequester` with the broker of `packages/cli/src/tui-prompt-handler.ts`, and deregisters it on unmount; the entry does not switch with a single submission, so busy-time input, continuation after resume, queued input, notification-driven turns and background sessions (roots created by `CreateSession` / `ForkSession` reuse the same broker, see [Session tool design 0.5](../../../../../docs/architecture/zcode-app-control-design.md)) can all reach the same approval queue. When not registered it fails closed.
- TUI rendering: the ordinary approval prompt shows the `description` in the tool input first as the user-readable explanation; for command-type input the preview shows only the `command` value, not the full JSON, and the panel does not show risk/mode policy metadata. The explanation and command preview must word-wrap by the current panel width and expand the panel height by the number of rendered lines, to avoid permission text covering the decision options or help line in a narrow terminal.
- Spark app-server: `apps/spark-cli/packages/bootstrap/src/zcode-protocol-entrypoint.ts` injects the Spark app-server broker, and ordinary tools are converted through the Spark app-server `requestPermission` into `Allow once`, `Always allow in this project` or `Deny`; a project allow returns `permissionUpdates` for core to write into the current project ruleset; `AskUserQuestion` currently goes through the `zcode.dev` elicitation extension request.

Existing test coverage:

- `packages/core/tests/permission-broker.test.ts`：pending request、client resolution、timeout cleanup、abort cleanup。
- `packages/core/tests/permission-service.test.ts`: permission judgment for build/plan/yolo modes, project rules and user-interaction tools.
- `packages/core/tests/tool-executor-trace.test.ts`: fail closed by default with no broker, execution after broker allow, project `permissionUpdates` persisted and hit by later calls, broker `modify` replacing input, hook allow/deny.
- `packages/core/tests/runtime-tool-loop.test.ts`: the runtime executes a side-effecting tool only after waiting for broker approval, and guarantees `permission_resolved` comes before `tool_call_started`.
- `packages/cli/tests/cli.unit.test.ts`: after registration the TUI `submitPrompt`, `sendInput` and approval requests outside a turn all connect to the runtime permission broker, and fail closed when not registered.
- `packages/tui/tests/tui.unit.test.ts`: the TUI approval UI, project allow update, and the interaction paths such as Esc/close/cancel.

Remaining boundary: session/global-level permission rulesets are still outside the scope of the first version; Spark app-server and the TUI currently expose only project-level remember allow, not reject always; finer-grained Bash/WebFetch rules should still be provided by a later tool policy.

## Runtime flow

The permission flow before a tool executes:

1. `ToolExecutor` calls `PermissionService.checkPermission`.
2. Returns `allow`: execute the tool directly.
3. Returns `deny`: record `permission_denied`, and the tool is not executed.
4. Returns `ask`: record `permission_requested`, then `PermissionBroker.requestPermission`
   races concurrently with the `PermissionRequest` hooks, and the decision that arrives first takes effect (see
   `permission-responder-race.md`; the broker must set up the reply channel synchronously in the `requestPermission` call,
   and clean up the pending prompt on abort).
5. The client returns:
   - `allow`: record `permission_resolved`, and execute the tool with the original input.
   - `modify`: record `permission_resolved`, and execute the tool with `modifiedInput`.
   - `deny`: record `permission_resolved`, the tool is not executed, and a structured `permission_denied` error is returned.
6. If the client returns `permissionUpdates`, core writes into the project permission ruleset before executing the tool, and updates the current permission judgment context.

`ask` is not an error state. Only when the client rejects, the request times out, execution is cancelled or the broker itself fails is it converted into a tool error.

## Broker contract

`PermissionBrokerPort` is a client-boundary contract, and its input must contain information that is displayable, auditable and recoverable:

- `requestId`: the ID of this permission request.
- `sessionId`, `turnId`, `traceId`, `toolCallId`: the full call-chain identifiers.
- `toolName`, `input`: the original tool call.
- `mode`, `ruleId`, `reason`: the policy source and the user-visible reason.
- `riskLevel`, `sideEffectScope`: the risk and the side-effect scope.
- `requestedAt`: the time it entered the pending state.

Return value:

- `decision`: `allow`, `deny`, `modify` or the reserved `escalate`.
- `reason`: an optional explanation from the client.
- `modifiedInput`: meaningful only for `modify`, and must be a complete replacement input, not a patch.
- `permissionUpdates`: an optional project-level rule update. The first version supports only `addRules`, to express "this project will later allow/ask/deny this kind of call".
- `resolvedAt`: the client response time; when absent it is filled by core.

The broker must support `AbortSignal`. If the turn is cancelled, the pending permission must also be cleaned up, to avoid a dangling promise in the background. The timeout is passed explicitly by the caller; when no timeout is configured the broker may wait for the client indefinitely.

## Events and state

Event semantics:

- `permission_requested`: recorded before entering the broker, and the projection adds the request to `pendingPermissions`.
- `permission_resolved`: the client's final reply to `ask`, and the projection removes the pending; `deny` marks the tool state as denied.
- `permission_denied`: the synchronous policy rejects directly, or an unrecoverable rejection where the broker cannot enter pending.

Tool state semantics:

- `scheduled` -> `waiting_permission` -> `running` -> `completed`
- `scheduled` -> `waiting_permission` -> `permission_denied`
- A synchronous `deny` can directly enter `permission_denied`

## Default behavior

When there is no client broker, the default broker must fail closed: return `deny` immediately, with a reason saying no interactive permission client is configured. This guarantees headless CLI, tests and background tasks never wait without bound.

When a client needs interactive permission, it should inject a broker explicitly:

- TUI/IDE: show the request, and call the resolver after the user clicks allow/deny.
- SDK: expose the request as an event or callback, replied to by the host process.
- Automation: a policy broker can be implemented to auto allow/deny by external rules, but `permission_resolved` must still be recorded.

## TUI minimal interaction

When the TUI is the first-version interactive client, it implements only the minimal usable UI for `ask` requests:

- The runtime still waits for the result through `PermissionBrokerPort.requestPermission`, and the TUI does not execute the tool directly.
- The approval box shown by the TUI does not depend on whether the current turn is busy, and contains `toolName`, `riskLevel`, `sideEffectScope`, `reason` and a truncated `input` preview; when the request's `sessionId` is not the current main session, the source background session is marked above the approval box.
- Keyboard operation uses explicit select-and-confirm: the approval box shows `Allow once`, `Always allow in this project` and `Deny`. `Deny` is selected by default; `Up`/`Down` move between options, `Enter` returns the current option, and `Escape` returns `deny`; `Ctrl-C` keeps cancelling the current TUI session and cleans up the pending through the abort signal.
- `Always allow in this project` returns only a project-level `permissionUpdates`. The first version can generate a tool-only rule first; finer-grained rules such as Bash/WebFetch will be suggested later by the tool policy.
- The TUI shows only the head-of-queue approval request at a time; if concurrent requests are supported later, they should be queued at the TUI layer, without changing the broker contract.
- `--prompt`, background tasks and entries with no interactive client keep using the default deny broker, to avoid unbounded waiting.

## Test requirements

When adding or changing permission capability, at least cover:

- After `ask`, the client `allow`s and the tool really executes.
- After `ask`, the client `allow`s and carries a project `permissionUpdates`, the rule is written into the project ruleset, and later calls in the same project that hit the rule no longer ask.
- Under `edit` mode, file editing tools such as `Write`, `Edit`, `ApplyPatch` are directly allowed, while Bash, MCP, user interaction, network or system-level operations are not passed automatically by `edit` mode.
- After `ask`, the client `modify`s, and the tool receives the replacement input.
- After `ask`, the client `deny`s, the tool does not execute, and the pending is removed.
- With no broker the default is deny, with no dangling.
- Cancellation or timeout cleans up the pending and keeps the traceId.

## Group session isolation (2026-09)

The project-only restriction above has one scoped extension: a trusted group input initializes `SessionInfo.permission.scope = "session"` before tools execute. Executor rule loading and remembered updates use that session's permission object, never `ProjectPermission`. Initialization drops inherited rules once; subsequent turns and cold resumes keep the task's own grants. Normal tasks without this marker retain project behavior. The marker is protocol metadata, not interpreted prompt text. See the root `docs/permission-project-approval.md` and `docs/bots-feishu-group-collaboration.md` for group authorization and client boundaries.
