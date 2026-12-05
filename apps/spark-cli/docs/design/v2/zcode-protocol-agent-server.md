# Spark Protocol Agent Server

## Background

The z-code desktop will no longer support multiple agents through the Spark app-server compatibility, and will only integrate zcode-cli as a private agent server. In desktop, SSH and Docker scenarios, the GUI/host process needs to connect to zcode-cli as a thin client, and the server uniformly holds the session, model, thinking depth, mode, messages and runtime state.

## Scope

- Add the `zcode app-server --stdio` entry, whose output carries only Spark Protocol NDJSON frames.
- `agent-server --stdio` is an alias of the same capability, to ease a later naming switch.
- The Spark Protocol schema is still exported as a single file by `packages/shared/src/zcode-protocol/index.ts` of the outer z-code workspace.
- v1 only implements the stdio transport; WebSocket is left for cloud IDE/remote sandbox to reuse the same envelope later.

## State ownership

The plugin `plugins/referenceCatalog` and `plugins/referenceCatalogWithCategory`, along the existing listing join,
project an optional `description` / `descriptionI18n` by full plugin ID. The fields are only used by the Picker to show the description by language,
and do not enter the capability identity frozen by the Session or the model-only reminder; when an old Host lacks the fields the UI leaves them blank.
For language fallback and acceptance rules see [Plugin conversation reference](../../../../../docs/plugin-reference-mention.md#2-已确认的四项产品决策).

- The server maintains the core session state: the current model, selectable models, last model, thinking depth, mode, permissions, projection, eventSeq, stateRevision, messages and events.
- The TUI/GUI only maintains display preferences, such as scroll position, focus, panel collapse state and uncommitted drafts.
- `session/subscribe` returns the subscription acknowledgement, gap events and an optional snapshot; the client must not mistake this wrapper layer for a snapshot.

## Entry chain

```txt
spark app-server --stdio
  -> runZCodeProtocolAgent
  -> SparkProtocolNdjsonConnection
  -> SparkProtocolAgentServer
  -> createSparkApp / AgentRuntime / SessionStore
```

## stdio output boundary

The stdout of `app-server --stdio` and `agent-server --stdio` is a strict Spark Protocol NDJSON
frame channel, not a generic log stream. The host continues to run strict schema
parsing on each non-empty stdout line; non-JSON lines must not be ignored for the sake of tolerating pollution.

After the CLI recognizes a stdio protocol command, it must, before loading `run.ts`, bootstrap and third-party SDKs,
install a process-level console boundary: `console.log/info/warn/debug/error` are uniformly written to stderr,
and only protocol output may be written to stdout (including the startup storage state frame). This boundary is kept until the process exits;
the independent assembly tests restore the original console through a disposer. The entry and run reuse the argument definitions, and enable the lifecycle only according to the actual command,
and must not mistake the values of options such as prompt/cwd for app-server.

```txt
SparkProtocolNdjsonConnection -> stdout -> Host JSON/schema parser
console.* / dependency logs    -> stderr -> Host log collector
```

This boundary applies to both desktop-local and SSH/WSL/Docker remote agents; it does not change the delivery semantics of protocol
messages, desktop continuous or web remote replayable.

## Protocol process lifecycle

The CLI entry takes over stdin/stdout and signals before the first asynchronous initialization, and owns the only shutdown deadline.
At startup it catches protocol bytes with a backpressured input buffer, and must not drop requests in order to observe EOF. bootstrap receives the cancellation signal, initiates exit and reads the same absolute deadline through
`RunZCodeProtocolAgentOptions.lifecycle`;
it only releases runtime resources, and does not decide the process exit code. The `--prepare-storage` Worker and plugin-host keep their own lifecycles.

```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> serving: initialization complete
  starting --> draining: stdin EOF
  serving --> draining: stdin EOF
  draining --> stopping: received requests complete or the 100ms drain expires
  starting --> stopping: stdin/stdout error, signal, uncaught exception
  serving --> stopping: stdin/stdout error, signal, uncaught exception
  stopping --> exited: cleanup and output flush complete, or 1500ms expires from the first close
```

- EOF stops accepting work; a limited number of received requests can finish responding, and a hanging handler cannot extend the exit indefinitely.
  The first close locks the reason, exit code and deadline; a later SIGTERM, EOF or error does not reset the budget.
- A stderr-only error does not close a healthy protocol. The entry installs a write boundary on the real stderr: a synchronous throw and an asynchronous error
  both only mark the sink unavailable, after which that stream is no longer written, and a write failure is not reported recursively; all console/diagnostics share this boundary.
- Model, tool and request errors already handled by the business layer keep the original protocol behavior. An unknown
  uncaughtException/unhandledRejection that reaches the process boundary is diagnosed only once, and then the run is cancelled, cleaned up and the process exits with a non-zero code.
- The server first rejects new requests, cancels reverse requests and operations, then closes all created apps, and finally releases the gateway.
  A late app creation must also be closed. This path does not call the product session/close, does not emit session.removed, and does not delete persistent sessions.
  bootstrap closes the sampler, MCP/broker, shared storage, Registry and telemetry within the same remaining budget; a single failure cannot stop the other items from being attempted.
- The Host invalidates the old protocol immediately, but stderr keeps being collected until the stream closes or a bounded drain; the exit report after the drain
  binds the original runtime identity and the first reason. A normal EOF grace is 1800ms, and a forced kill of the process tree is still bound by the original total budget.
  The CLI's E2E coverage can additionally reserve 500ms for disk writes, and the Host follows the coverage EOF window.
- The Host creates a new generation by the existing on-demand mechanism, and does not automatically resend user commands. A phone attachment disconnect
  does not trigger the shared CLI to exit; the owner and recovery semantics of desktop continuous / mobile replayable are unchanged.

Acceptance includes a real broken pipe not triggering itself, a stderr-only disconnect still responding, EOF during startup/idle/in flight, unknown exceptions and
repeated signals exiting within bounds, short requests responding on half close, cleanup of hanging and late handlers, and last-line diagnostic collection.

## v1 methods

- session: `create`、`resume`、`list`、`read`、`messages`、`events`、`subscribe`、`send`、`stop`、`setModel`、`setThoughtLevel`、`setMode`、`close`
- `session/releaseUnderDirectory { directory }`: selects all resident sessions whose cwd (`record.workspace.workspacePath`) is inside that directory. If any session is busy (resident blocking work, pending interaction or queued commands, the same judgment as for permanently deleting data), none is unloaded, returning `{ released: [], busy }`; otherwise all are deactivated from residency, returning `{ released, busy: [] }`. It does not delete persistent sessions and does not emit `session.removed`. Used by the Host before deleting a managed worktree (`docs/git/worktree.md` §8.3), provided with the `worktreeCwd` capability.
- workspace: `readState`
- process: `childProcesses`: returns the MCP child processes `{ pid, serverName, mcpSource, pluginName? }` that still have live processes in the MCP tracker's memory. Pure memory, no I/O; `pluginName` comes from the `plugin:<name>:<key>` namespace, and an MCP injected by the host CLI for an official plugin (such as `node_repl`) is reverse-looked-up by `OFFICIAL_PLUGIN_DEFINITIONS.hostMcpServerNames`. The desktop resource manager uses it to attribute the pids on the Host-side `ps` process tree to built-in / community plugins (see the desktop repo `docs/electron/resource-manager.md`), and CPU/memory sampling is not done inside the CLI.
- blocking request: later extended by `interaction/requestPermission`, `interaction/requestUserInput` through server-to-client requests

## Verification

### Startup convention of the desktop bytecode trial

- `SPARK_DESKTOP_AGENT_BYTECODE=1` is an experimental switch the Dev desktop launcher passes to the Host, off by default;
  an ordinary Dev launch explicitly turns it off, and `pnpm dev:desktop:bytecode` explicitly turns it on. When it is not on, leftover bytecode is ignored.
- Only Electron's workspace dist resolution path selects `zcode.bytecode.cjs` in the same directory; an explicit
  `SPARK_AGENT_SERVER_COMMAND` keeps the highest priority, and non-Electron/remote keep the original entry.
- When on, a missing bytecode entry is reported as an error directly; falling back to JS is forbidden, to avoid distorting the A/B data.
- The contracts of `app-server --stdio`, `--surface`, cwd, stdin EOF, stdout frames and stderr diagnostics are unchanged.
  `storagePreparationEntry` still points to the ordinary `spark.cjs`, and the preparation protocol of the Host Worker is not changed.
- The bytecode is bound to the Electron/Node/V8, platform/architecture and V8 cache identity at generation time, and must be rebuilt after an upgrade.
  The coverage build and the bytecode trial are mutually exclusive; for the full build/measurement boundary see
  [Desktop packaging doc](../../../../../docs/electron/desktop-bundle.md#桌面-stdio-agent-字节码试验).

- The bootstrap unit tests cover the return shape of create/read/subscribe, and the `state.updated` notification of server-owned model state mutation.
- The CLI unit tests cover `app-server --stdio` dispatching to `runZCodeProtocolAgent`.
- The CLI protocol entry test covers that when third-party code calls `console.debug` stdout stays empty and the log goes into stderr, and verifies that the console is restored after the command ends.
- The real child process regression uses an MCP server that does not declare the `tools` capability, constraining `mcp/list` to return legal JSON and the transport to show no `protocol_parse_error`.
- The app integration smoke test covers `ISparkAgentService.initialize()` starting the stdio agent, `session/create` returning a snapshot, and `session/read` reading the same session.

### Execution telemetry source of QR-code remote control

The Host injects an optional `inputOrigin=desktop|mobile` into the V4 command envelope, and the CLI reuses the input intent
to save it into each kind of new input (first send, goal, edit/retry); queue promotion keeps the original intent source. TurnStarted
telemetry projects only the source and the run configuration without body text, and does not transmit input body text. History hydration/recovery does not generate telemetry.
The execution service consumes the live fact to close out remote-control completion/step; the delivery of phone replayable and desktop continuous is unchanged.
