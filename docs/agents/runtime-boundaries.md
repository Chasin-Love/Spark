# Process, workspace and realtime-link boundaries

Read this before changing the process responsibilities of main/host/services, workspace isolation, session/task, the input queue, stream, snapshot or the remote-control link. Only cross-module constraints are kept here; concrete implementation follows the matching current-facts documents and contracts.

## Process ownership

- The App talks to the Agent over child-process stdio; the protocol is `@spark/protocol`.
- Main only handles windows/native dialogs, process forks, broadcast relaying, log receiving, and remote-control auth/pairing/heartbeat, payload pass-through and host attachment scheduling; session/task, stream, queue and snapshot business state stays with the business owners.
- Each BrowserWindow has exactly one window-scoped Local Host, connected directly to the renderer through a MessagePort. Multiple local workspace tabs in the same window share that Host, and services are isolated by workspaceKey; do not turn a workspace service scope into its own Host process.
- The Local Host carries file/system/terminal/setting/credential/broadcast through `createLocalServices({ parentPort })`. Agent selection is managed uniformly by the ProcessManager: local no-project workspaces share the chat CLI, while projects and remote stay independent; workspaceKey is still used for business isolation. Active ownership is fixed until the process exits; see [Shared CLI](../shared-task-cli.md).
- SSH/WSL/Docker/Server workspaces are created or reused by the same Local Host's `RemoteConnectionRegistry` and opened as logical tabs/sessions; no standalone Desktop Remote Host is created, and broadcast remains a desktop-local behavior.
- Phone `/remote` connects through shared-host attachment to the desktop's existing local host or a remote workspace session host. Building a separate runtime, local host or SSH/WSL/Docker session for the phone is an architecture change: communicate first, update the architecture docs and complete desktop/phone regression.
- The external relay only carries auth, pairing, heartbeat and `rpc-frame`/app payload pass-through; it holds no business state.

## Concurrent startup and release

Model execution startup for the same `workspaceKey` is carried by one in-flight Promise in the Service, covering Provider
readiness reads, read-only runtime reuse/startup and model execution capability upgrades. Concurrent warmup, draft prewarm and first
send share that result; do not misread another caller's success removing the wait record as the workspace being released.
A real `disposeWorkspace` still cancels the old waiting identity, and the old continuation must not resurrect the runtime; reopening
the same path uses a new identity. When the Provider is not ready, nothing starts, and later ready events can still retry.
If a ready event interleaves with an old readiness read, wait for the old attempt to settle first, then confirm the waiting identity and read the new state;
the new event must not reuse the old not-ready result and then disappear.

```text
warmup / createSession / sendText → workspace startup Promise → ready → respective commands
                                            │
                            disposeWorkspace → cancelled → old calls fail
```

This state only controls runtime startup; it does not take over the CLI CommandInbox; desktop continuous and phone replayable
keep using their own trusted clientMode, the original owner/lease and the same shared-host runtime.

Shared CLI process startup merges at the physical process layer; configuration snapshots, capability initialization and message ownership are still prepared per logical workspace,
and read-only subscription and sending share the preparation barrier. Releasing a prewarmed draft only closes the matching deferred session and does not recycle the shared process.
An explicit process rebuild or a process exit publishes invalidation to all bound workspaces, and the next allocation is allowed only after the process tree cleanup completes.

## Workspace identity

- `workspaceIdentity` is identity/isolation; `workspacePath` is the real file path. All identity judgments uniformly use `workspaceKey = workspaceIdentity?.trim() || workspacePath`.
- The identity semantics cover tab dedup, session binding, cache/queue/persistence keys, cross-process request correlation, workspace config directory isolation and remote history matching.
- File reads/writes, command cwd, Git operations, path display and user path input keep using `workspacePath`.
- Remote workspaces must pass `workspaceIdentity`; construction/parsing reuses the unified helper such as `buildRemoteWorkspaceIdentity`, with no hand-written splicing rules in business code.
- Locally, omitting identity stays allowed and falls back to path; no new local identity format is added. Workspace isolation interfaces accept an optional identity, keeping old callers compatible.
- The remote-control link carries `workspaceIdentity` and `remoteSessionId` end to end; bridge, snapshot, queue, owner command and cache/dedup keys must not match by path alone.

## Input and realtime messages

```text
desktop desktop-continuous ─ direct continuous realtime link ─┐
                                                              ├─ same task owner
phone web-remote-replayable ─ snapshot + gap recovery ─────────┘

desktop/phone submitted input → trusted attachment injects clientMode → owner/lease routing
                 → CLI/runtime CommandInbox serial admission → FIFO execution
Renderer: unsubmitted draft + pending optimistic overlay
```

- Desktop defaults to direct continuous; phone remote control defaults to replayable. The desktop does not splice the phone's run-state recovery messages, and the phone does not bypass the replayable gap/snapshot recovery.
- When modifying `getTaskSnapshot`, dynamic task event, stream mirror, runtime snapshot, queued prompt, task command, permission/elicitation, stop generation or reconnect recovery, explicitly pass/check `clientMode` and `deliveryKind`.
- Submitted busy/running input is received uniformly by the CLI/runtime `CommandInbox`; FIFO follows the CLI serial admission order. The Host's owner/lease only routes and does not keep a second accepted input queue; a command keeps the clientMode injected by the trusted attachment.
- owner/lease/owner command still own the single owner of a running task, cross-host routing, blocking request responses and stale-run protection. These checks must not be deleted merely because the shared-host main path exists; a change must prove the dependencies of remote workspace, bot/proxy and cross-host fallback are all handled.

Before changing the remote-control/realtime behavior above, read the following current-facts documents for the problem; historical plans/specs are background only:

- [Remote-control architecture](../web-remote-control/web-remote-control-architecture.md): attachment, process responsibilities and remote workspaces.
- [Realtime sync](../web-remote-control/task-realtime-sync.md): continuous/replayable, snapshot, gap and reconnect.
- [Input queue](../web-remote-control-task-command-queue.md): CommandInbox, admission and cross-end command routing.

## Runtime evidence

- RPC channels use [LoggingChannelServer / LoggingChannelClient](../../packages/rpc/src/logging-middleware.ts) to record channels, commands and durations; prefer the existing logs to locate call chains.
- Agent session trajectories are in `~/.spark/cli/rollout` or `~/.spark/cli/debug`; CLI logs are in `~/.spark/cli/log`.
- For UI reproduction, prefer agent-browser; on failure, direct CDP debugging works, the development default port is 9229, and the actual listening port must be verified before connecting.
- Verification covers the affected desktop-local and phone-remote paths separately, recording owner, event order, identity and delivery boundary evidence; a missing necessary environment follows the blocking rules in the root AGENTS.md.
