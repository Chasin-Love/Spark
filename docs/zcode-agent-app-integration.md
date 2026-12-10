# Spark Agent and App Current Integration

Last updated: 2026-09-04

The Spark App only starts the Spark Agent (`zcode app-server --stdio` from `apps/spark-cli`). The retired multi-Agent
process manager, third-party runtime installer, proxy traffic and UI agent switch are not part of the current product path.

## Process and service boundaries

```text
Renderer / Web UI
  -> hooks / IServiceAccessor
  -> IZCodeAgentService（V4 command/topic）
     IZCodeSessionService(surviving lifecycle/workspace config facade)
     IZCodeTaskService(list organization state, compat queries and remote wrapper)
  -> window-scoped Local Host Process
  -> SparkAgentProcessManager
  -> workspaceKey-scoped spark app-server --stdio
```

- The UI does not manage subprocesses, does not parse stdio frames, and does not directly call service concrete implementations.
- Each BrowserWindow has one Local Host; multiple local workspaces in the same window share that process through the
  workspaceKey service scope, and no separate Local Host is started per workspace.
- A remote workspace additionally creates or reuses a window/target-scoped Remote Host. The Remote Host and the window Local Host are different processes,
  responsible for connecting to the corresponding SSH/WSL/Docker/Server environment; broadcast is still provided by desktop local services.
- Agent processes are isolated by `workspaceKey = workspaceIdentity?.trim() || workspacePath` and single-flighted on concurrent starts.
- Phone `/remote` attaches to the desktop window's existing local/remote host and CLI, and does not create a phone-side Agent runtime.
- main/relay only handles the window, pairing, auth, heartbeat and frame/app payload forwarding, and does not store conversation state.

## State ownership

| State | Authority |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| transcript, turn/row, phase, actions, queue, interaction, goal, background work, session config | CLI V4 projection/runtime |
| Provider Config, Registry and credentials | the current Environment; Host/Worker build from that Environment's Config/Credential Source, and no Registry is pushed across Environments |
| pin/archive/group/unread, list search compat metadata | host tasks-index |
| draft, scroll, focus, panel, optimistic pending overlay | renderer/web local |

`zcodeSessionStore` still carries the workspace shell, task list cache, unread/optimistic organization state and some compat service projections, but no longer
owns the V4 conversation transcript or bound session config. The UI conversation read path is
`ConversationProjectionStore` / `SessionDataLayer`, and the list liveness read path is sessions-index.

## Protocol

stdio uses LF-delimited NDJSON, with the schema in `packages/shared/src/zcode-protocol-v4/`. The Host's
`zcodeProtocolClient` and `zcodeStdioTransport` handle requests, notifications and runtime generations; high-frequency raw frame/chunk logs must
use the service logger's `debug`.

Main paths:

- Read: `conversation/<sessionId>`, `sessions-index/<workspaceId>`,
  `workspace-config/<workspaceId>` topics;
- Write: V4 command envelope + command ACK/query;
- Recovery: desktop continuous and mobile replayable use independent subscription ownership and delivery kind,
  eventually converging to the same snapshot;
- The old `session/*` schema may only maintain the remaining compat facade and cannot take on new conversation features.

See [Spark Protocol](./zcode-protocol.md) for details.

## Provider readiness and startup

Provider readiness only gates write paths that change session/workspace or execute models. The Service checks that the current Environment
Registry has at least one runnable Provider/Model and the required access material; the check only validates this Environment's structure and does no network probing. When unmet, write paths return the stable
`provider_not_ready`, no draft session is created, and the draft UI shows the existing missing-model-config entry.

The read-only control plane does not depend on models: `sessions-index`, existing `conversation/<sessionId>` and their resync/unsubscribe can start on demand and
reuse the workspace CLI, so the task list and history still display when there is no model or credential migration fails. After a read-only start, later
`createSession` / commands must still pass the readiness gate again; an active client cannot become a bypass condition. This fix adds no protocol fields,
and does not change the desktop continuous, mobile replayable, connection ownership or workspace identity boundaries.

`provider_not_ready` is the normal waiting state of a new user who has not finished configuration, not a sessions-index subscription failure. When the Registry becomes ready,
the Agent Service reuses the Worker already started by the read-only subscription, or starts one per workspaceKey if not started yet; the Worker rebuilds the Registry from the current
Environment's Config Source; topic
subscriptions do not need to wait for model config, and cannot require the user to restart the App.

All topic retry reasons must use a bounded enum, and concatenating the previous round's log reason into the next round is forbidden. Persistent non-readiness failures may keep
automatic recovery, but the same error's production `warn` is capped at once per minute; after a subscription is established successfully, that topic's backoff and rate-limit state is cleared, so a later
new failure can still immediately leave its first diagnostic log.

When the Registry later becomes ready, the Service enables the model execution capability of registered workspaces once per workspaceKey.
When the config later becomes invalid, it updates the current Environment Registry but does not proactively kill already-running processes. A remote workspace's read-only subscription still starts the target CLI along the existing desktop
shared-host attachment; phone `/remote` must not start another Agent/runtime because of this.

The draft model is not "entirely decided by Agent defaults": a V4 draft reads the workspace catalog and the global last selection under that workspace,
and establishes the CLI session initial values by pre-warming `createSession.config` / CAS. Existing sessions always follow the snapshot config.

## Startup workspace unavailable

Desktop startup uses only the last active local workspace to decide whether the UI enters read-only recovery. When the path is missing, not a directory or inaccessible:

- Still restore the original workspace tab, tasks-index and historical sessions;
- Mark it `unavailable-local-directory` for the renderer lifetime, without writing back to settings or polling while running;
- Allow read-only browsing, searching, copying, switching/closing workspaces and settings;
- Forbid entries that modify session/workspace: send, retry, fork, compact, list mutation, attachments, file tree, Git, terminal, etc.;
- The local desktop recovery path always ensures an app-managed conversation backing workspace exists, and uses it as the local Host's
  Agent spawn fallback; any restored local workspace (including non-active historical workspaces) degrades to that directory only when its own cwd
  is unavailable, and the protocol workspacePath/identity keeps the original value.

Remote workspaces and non-active local workspaces do not participate in the startup UI availability decision. A non-active historical workspace is
dynamically checked for a real cwd by the Agent spawn preflight when tasks-index establishes a background subscription; a missing directory must not cause Helper `ENOENT`
or persistent restarts. The active path stays read-only after recovering while running, and is re-judged on the next startup.

## Remote resources and packaging

The current default remote deploy/desktop packaging keeps only the Spark Agent and necessary tools/runtimes (such as Node, node-pty, ripgrep and each platform's
search runtime). The historical `resourcePackages.selectedPackageIds` is only read for compatibility and cannot trim currently required resources. Build scripts,
signing and the Windows resource lock check must not bring retired third-party runtimes left on the machine back into the artifacts.

- `@spark/desktop`'s `prepare:glm` is kept only as a compat fallback for manually downloading the old native Agent; default local packaging uses
  `prepare:agent-bundle` to prepare `zcode.cjs`. `prepare:native-search` downloads the `bfs`, `ugrep`, `ripgrep`
  prebuilt archives per target platform, and the old `prepare:rg` is no longer exposed as an independently maintained entry.
- `pnpm dev:desktop`'s local runtime self-check only fills in the current platform's native-search toolset and required platform helpers:
  the toolset is `bfs`, `ugrep`, `ripgrep` on macOS/Linux, and `ugrep`, `ripgrep` on Windows x64/arm64; the self-check no longer
  checks or downloads `glm/zcode-agent`. The dev Agent is built by `dev-desktop-env.mjs`, which after `pre-dev` calls
  `build-desktop-agent-cli.mjs`, and the runtime prefers the workspace's own `dist/zcode.cjs`.
- The desktop installer carries `resources/glm/zcode.cjs`, `resources/tools/ugrep` and `resources/tools/ripgrep`;
  macOS/Linux additionally carries `resources/tools/bfs`.

The Agent runtime version source of truth is `packages/shared/src/zcode-agent-runtime.ts`. Local development, desktop build, remote
manifest and download logic should all read it, no longer inferring from the old provider runtime manifest.

## Current entries

- `packages/services/src/spark-agent/zcodeAgentService.ts`
- `packages/services/src/spark-agent/zcodeAgentProcessManager.ts`
- `packages/services/src/spark-agent/zcodeProtocolClient.ts`
- `packages/services/src/spark-agent/zcodeStdioTransport.ts`
- `packages/services/src/spark-agent/zcodeAgentConnectionScope.ts`
- `packages/ui/src/v4/V4ConversationContext.tsx`
- `packages/ui/src/v4/SessionPane.tsx`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol-entrypoint.ts`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server.ts`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/v4-gateway.ts`
