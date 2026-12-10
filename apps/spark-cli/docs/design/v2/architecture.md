# Spark CLI Architecture Design v2

## Document Scope

`architecture-v2` is an architecture boundary document, not an interface implementation document.

It keeps the valuable module division, dependency direction, state principles and evolution order from `architecture-v1`, but deliberately removes all premature code details. This document may keep candidate variable names, module names, interface names and event concepts, but does not define field lists, method signatures, full enums, protocol payloads, class implementations, example code or database structures.

The reason is simple: the module boundaries of a Coding Agent CLI can only become stable after repeated feedback from front-line implementers, testers and real user flows. At this point the architect should first define direction, constraints, verification questions and feedback loops, rather than fixing every port, schema, tool contract, provider capability and storage record in advance.

Goals of this document:

- Make the system layering and dependency direction clear.
- Make clear which capabilities must converge on the infrastructure boundary.
- Make clear what core can and cannot depend on.
- Make clear which interfaces are only candidate names and have not entered a stable contract.
- Make clear which detailed designs in the implementation phase must be driven by execution feedback.

What this document does not do:

- No TypeScript pseudo-code.
- No specific fields, methods or parameters.
- No full RPC method table.
- No final schemas for provider, tool, storage or sandbox.
- Does not treat example implementations as architecture decisions.

---

## 1. Overall Architecture

Spark CLI is organized in four layers:

- `app/bootstrap`
- `application/core`
- `adapters/infra`
- `contracts/`

### 1.1 Layer Responsibilities

`contracts/` is the contract layer for all cross-boundary interaction. It carries only stable schemas, port names, capability descriptions, event semantics, error types and permission metadata. It does not depend on business implementations, adapters, UI, provider SDKs, the file system, the network or the process environment.

`core/` is the business state machine and scheduling layer. It is responsible for domain logic such as session, turn, agent loop, tool lifecycle, permission, compact, rewind, subagent, mailbox, memory, hooks and mode. core only expresses intent and does not touch the outside world directly.

`adapters/` is the external I/O implementation layer. It is responsible for concrete side effects such as the file system, child processes, network, SQLite, artifact, provider, MCP, Spark app-server, config loader, logger, metrics and sandbox. All adapters must expose their capabilities through contracts.

`bootstrap/` is the composition and entry layer. It is responsible for startup, dependency wiring, rendering, exit codes and process boundaries of entry points such as CLI, TUI, server and SDK. It is the only place allowed to assemble core and adapters together.

### 1.2 Detailed Layer Responsibilities

#### contracts/

**Responsibilities**:
- Define the port interfaces for all cross-boundary interaction
- Define session event types and semantics
- Define error types and error codes
- Define capability descriptions of providers/tools
- Carry no business logic or implementation details

**Internal structure**:
```
contracts/src/
├── interfaces/         # Port interface definitions
├── events/           # Event types and semantics
├── errors/           # Error types and error codes
└── capabilities/    # Capability descriptions
```

#### core/

**Responsibilities**:
- Implement the business state machine
- Drive the agent loop
- Turn scheduling and state transitions
- Session management
- Orchestrate tools, providers and permissions
- Do not call external I/O directly

**Internal structure**:
```
core/
├── src/
│   ├── agent/        # AgentRuntime - core scheduler
│   ├── session/      # Session management
│   ├── tool/        # ToolSystem
│   ├── permission/  # PermissionService
│   ├── provider/    # Provider orchestration
│   ├── hooks/       # HookRunner
│   ├── subagent/    # SubagentRuntime + Mailbox
│   ├── state/       # Compact + Rewind
│   ├── memory/      # MemoryPipeline
│   └── sandbox/    # SandboxPort
```

#### adapters/

**Responsibilities**:
- Implement the port interfaces defined by contracts
- Handle all external I/O side effects
- Concrete implementations of the file system, child processes, HTTP, SQLite, etc.
- Provider SDK adaptation

**Internal structure**:
```
adapters/
├── storage/   # SQLite, File and other storage implementations
├── fs/       # File system
├── exec/     # Child process execution
├── http/     # HTTP client
└── provider/ # Model adapters
```

#### bootstrap/

**Responsibilities**:
- composition root
- Dependency injection configuration
- Assembly of the layers
- Application startup and exit

---

### 1.3 Dependency Direction

Allowed compile-time dependency directions:

- `bootstrap` may depend on `contracts`, `core`, `adapters`, `cli`, `tui`.
- `core` depends only on `contracts`.
- `adapters` depend only on `contracts`.
- `contracts` depends on no upper layer.

Forbidden dependency directions:

- core depends on adapters.
- core depends on a provider SDK.
- core depends on SQLite, the file system, the network, child processes or `process.env`.
- adapters depend on core.
- contracts depends on core, adapters or bootstrap.

At runtime, adapter capabilities may be called back through dependency injection, but compile-time dependencies must stay one-way.

### 1.4 Startup Principles

The startup flow keeps only the architectural order and does not fix implementation details:

1. The entry layer parses the minimal startup information and creates the top-level execution context.
2. The config system merges defaults, user config, project config, environment variables and CLI arguments by explicit priority. The enable/disable switches of skills and commands (`skillOverrides`, `commandOverrides`) are merged by path: if user and project each disable one skill, both are disabled. For the merge rules of other nested objects see [config merge legacy issues](../../../../../docs/issues/config-merge-legacy/01-nested-fields-replaced-by-higher-layer.md).
3. All project-owned environment variables use the `FORGE_` prefix.
4. bootstrap creates the base adapters and injects them into core.
5. storage performs the necessary initialization and migration.
6. core restores or creates a session and generates a projection through event replay.
7. UI, CLI, SDK or server subscribe to state changes.
8. Every round of user input advances through session events, not through implicit in-memory state.

### 1.5 CLI/TUI Default Entry Contract

For human interaction, `forge` with no command and no arguments should enter the local TUI by default instead of printing help. `forge tui` is an explicit alias for the same entry; `forge --prompt <text>` remains the script-friendly single-turn non-interactive entry.

The TUI takes over the whole terminal screen by default, keeps an input box at the bottom, and Enter submits the current question; above it, user messages and agent replies are shown in chronological order. The TUI is only responsible for input collection, layout rendering, status hints and exit cleanup, and does not directly hold the internal implementation of provider, tool, permission or event store.

In TUI mode the entry layer must take over raw `process.stderr` before loading modules such as bootstrap, provider and storage that may produce process-level diagnostic output. During a normal TUI session raw `stderr` must not be written to the terminal directly, to avoid Node runtime warnings, adapter warnings or background diagnostics breaking the full-screen UI; this output should first go into a TUI diagnostic buffer or controlled log. Controlled errors such as entry layer, argument parsing and TUI startup failures may be written back to the terminal through an explicit passthrough so real errors are not silent, but startup-time raw warnings must not be flushed back into the user interface. Non-TUI CLI mode keeps the Unix-style I/O contract: results go to `stdout`, diagnostics and errors go to `stderr`; the entry layer may only filter Node runtime warnings that are clearly attributed and do not change the result of the user's action, for example the experimental SQLite notice printed when Node 24+ loads `node:sqlite`, and must not silence all of `stderr`.

When the TUI submits a question it enters bootstrap/core through a restricted callback injected by the entry layer. The callback is responsible for creating or reusing a session, passing the same trace chain, executing the turn, and returning the final reply to the TUI for rendering; later submissions within the same runtime must reuse the session-level message history instead of rebuilding context each round. This guarantees a continuous multi-turn local agent CLI experience while keeping the boundary between UI and the business state machine clear.

---

## 2. Repository Structure

```
packages/
├── contracts/          # Protocol layer - port, event, error, capability definitions
│   ├── src/
│   │   ├── interfaces/
│   │   ├── events/
│   │   ├── errors/
│   │   └── capabilities/
│   └── package.json
│
├── core/              # Core business layer - agent runtime, session, tool, etc.
│   ├── src/
│   │   ├── agent/
│   │   ├── session/
│   │   ├── tool/
│   │   ├── permission/
│   │   └── ...
│   └── package.json
│
├── adapters/          # Adapter layer - external I/O implementations
│   ├── src/
│   │   ├── storage/
│   │   ├── fs/
│   │   ├── exec/
│   │   ├── http/
│   │   └── provider/
│   └── package.json
│
├── bootstrap/         # Composition layer - dependency wiring and startup
│   ├── src/
│   └── package.json
│
├── cli/               # CLI entry
├── tui/               # TUI entry
├── shared-types/      # Shared types
└── swift-bridge/     # Swift bridge (unchanged)
```

---

## 3. Interface Maturity

v2 introduces interface maturity instead of defining all interfaces at once.

### 3.1 Maturity Levels

`L0 Concept`: only confirms domain concepts and boundaries. For example `ToolRuntime`, `ProviderAdapter`, `SessionEventStore`.

`L1 Candidate Contract`: candidate interface names, responsibilities and constraints appear, but fields, methods and error shapes are not promised to be stable.

`L2 Executable Contract`: verified by a first implementation, with runtime schema, error types, permission metadata, timeout and cancellation semantics filled in.

`L3 Stable Contract`: verified with real tools, providers, session recovery, cross-platform tests and failure paths, then enters the stable API.

### 3.2 Feedback Loop

The landing of each key contract must go through:

1. The architecture proposes boundaries and invariants.
2. The implementer does a minimal implementation or spike.
3. Record details that were forced to leak during implementation, duplicated adaptation logic and paths that are hard to test.
4. The architecture adjusts the contract based on feedback.
5. Fill in schema, error types, tests and observation points.
6. Then decide whether to raise the maturity.

### 3.3 Interfaces That Cannot Be Stabilized Early

The following contracts must not have their details fixed in v2:

- `Tool`
- `ToolRegistry`
- `ToolRuntime`
- `ProviderAdapter`
- `ProviderCapabilities`
- `ModelCapabilities`
- `FileSystemPort`
- `FileWriteAdapter`
- `ExecutionPort`
- `HttpClient`
- `SandboxPort`
- `PermissionPort`
- `SessionEventStore`
- `ArtifactStore`
- `MemoryPort`
- `Transport`
- `McpAdapter`
- `AppServerTransport`

These names may appear as candidate boundaries, but the fields, methods, schemas and error shapes must be confirmed after separate design and implementation feedback.

---

## 4. Application-layer Communication Architecture

The core logic and the interaction layer need a clear protocol boundary, supporting two forms: local direct connection and remote proxy.

### 4.1 Local Mode

In local mode the CLI and TUI can run in the same process as core. The interaction layer does not read or write core internal objects directly, but submits commands, subscribes to events and reads projections through a unified transport boundary.

Candidate names:

- `Transport`
- `LocalTransport`
- `AgentCore`
- `ServerNotification`

These names only indicate direction, not final interface signatures.

### 4.2 Remote Mode

Remote mode serves SDK integration, remote TUI, background server or multi-process scenarios. The remote protocol needs to support request/response, server push, cancellation, error normalization, trace propagation and permission interaction.

Candidate names:

- `WebSocketTransport`
- `JsonRpcServer`
- `RpcRequest`
- `RpcResponse`

v2 does not define a concrete RPC method table. RPC methods must be distilled from real CLI/TUI/SDK operation flows, not enumerated all at once from the architecture document.

### 4.3 Communication Principles

- The UI subscribes to the event stream or projection, not to core internal objects.
- The remote protocol carries trace context.
- Large content is not stuffed directly into protocol messages; it goes into artifact/storage and a reference is returned.
- Protocol errors must be reliably recognizable by the UI, logs and automated tests.
- Local and remote modes reuse the same set of domain commands and event semantics as much as possible.

---

## 5. Cross-cutting Capabilities

Cross-cutting capabilities must have their boundaries designed first, because they run through all modules.

### 5.1 Logger and Trace

Logging and trace are first-class foundational capabilities. Every session, turn, message, tool call, provider request, permission, subagent, storage operation and external I/O should belong under the same top-level `traceId`.

For the detailed contract see [logging.md](./logging.md).

Candidate names:

- `Logger`
- `TraceContext`
- `ExecutionContext`

Design constraints:

- Trace must propagate across async tasks.
- Trace must propagate across processes or remote protocols.
- Logs must not leak secrets, tokens, private data or full user content by default.
- Both adapters and core services must receive context, rather than generating unrelated traces ad hoc.

### 5.2 Config

Configuration is an explicit layered system, not scattered environment variable reads.

Configuration priority should stay clear and cover at least:

- system default
- user config
- project config
- session config
- environment
- CLI arguments

Design constraints:

- Project-owned environment variables all use the `FORGE_` prefix.
- Security-related configuration must be traceable to its source.
- core does not read environment variables directly.
- Differences in provider, model, tool, sandbox and so on should not all be stuffed into the base configuration.
- Configuration subscriptions should be scoped, not turned into a global broadcast.

Candidate names:

- `ConfigPort`
- `RuntimeConfig`
- `ConfigStorage`

### 5.3 Storage

Storage needs to distinguish facts, views and large content.

Storage layers:

- `EventStore`：session truth，append-only。
- `Projection`: a rebuildable query view.
- `ArtifactStore`: large results, attachments, model stream fragments, tool output references.
- `ConfigStorage`: configuration persistence.
- `MemoryStore`: long-term memory across sessions.

Design constraints:

- Session events are the source of truth.
- A corrupted projection can be discarded and rebuilt.
- Large tool results are not fed back directly into the model context.
- A storage adapter must handle migration, concurrency, corruption recovery and structured errors.
- The concrete database table structure is not defined in v2.

Candidate names:

- `SessionEventStore`
- `ProjectionStorage`
- `ArtifactStore`
- `MemoryStore`

### 5.4 Feature Gate

Local feature gates are used by default. A remote feature flag can only be an optional adapter and cannot be on the P0 startup path.

Design constraints:

- The CLI can still start when the network is unavailable.
- A remote gate must have a local fallback and a kill switch.
- Feature decisions must be testable and traceable.
- Details such as remote services, proxies and custom certificates converge in the network adapter.

Candidate names:

- `FeatureGate`

### 5.5 i18n

i18n is for UI copy, error messages and user-visible messages. It should not turn business errors into plain strings.

Design constraints:

- Error types and error codes are stabilized first, then localized.
- core may depend on message keys, but not on UI rendering.
- At least Chinese and English are supported.
- Fallback rules must be explicit.

Candidate names:

- `I18n`
- `MessageKey`
- `Locale`

### 5.6 Network

All network access converges on a unified network boundary; business modules must not call low-level network APIs directly.

Design constraints:

- Support timeout, cancellation, retry, backoff, proxy, custom certificates and error normalization.
- Trace context must propagate.
- Provider, MCP, remote feature gate, web fetch and so on all go through the same kind of network adapter.
- Network errors cannot be judged by text alone.

Candidate names:

- `HttpClient`
- `RequestOptions`

---

## 6. Core Layer Modules

core is the business state machine. It depends only on contracts and does no external I/O directly.

### 6.1 Agent Runtime

Agent Runtime is the core scheduler, responsible for receiving input, advancing turns, calling providers, scheduling tools, handling cancellation, recovering sessions and generating events. It does not carry specific business logic but orchestrates the subsystems.

Design constraints:

- Any state advance first forms a session event.
- In-memory state is only a projection or runtime cache, not the truth.
- Model streams, tool calls, permission requests, errors and cancellation are all turned into events.
- Crash recovery relies on event replay.
- Rewind does not delete history but appends new state changes.

Candidate names:

- `AgentRuntime`
- `SessionService`
- `EventReducer`
- `SessionProjection`
- `ConversationView`
- `ToolCallView`
- `PendingPermissionView`

### 6.2 Session Event

Session Event is the source of truth of the system, but v2 does not define specific event fields or the full event enum.

Event semantics need to cover:

- session lifecycle
- turn lifecycle
- message lifecycle
- model request and streaming
- tool call lifecycle
- permission request and resolution
- checkpoint、snapshot、compact、rewind
- artifact lifecycle
- subagent and mailbox
- error、cancel、interrupt

Design constraints:

- Events must carry propagatable context.
- Events must be persistable, replayable and migratable.
- Event payloads need a runtime schema.
- Event version upgrades need a compatibility strategy.

Candidate names:

- `SessionEvent`
- `SessionEventType`

### 6.3 Tool System

The Tool System turns model intent into external actions that are approvable, auditable, cancellable and recoverable.

v2 keeps only the tool boundary and does not define tool interface details.

Design constraints:

- Every tool must declare input schema, output schema, read-only-ness, destructiveness, concurrency safety, timeout, cancellation semantics, permission needs, maximum output size and side-effect scope.
- Tools with side effects should declare idempotency and a recovery strategy where possible.
- When tool output is too large it goes into artifact/storage, and only a summary and a reference are returned.
- The tool runtime must not bypass permission, trace, audit and the adapter contract.
- Tools exposed by MCP, plugins and subagents must also go through unified capability and schema validation.

Candidate names:

- `Tool`
- `ToolRegistry`
- `ToolRuntime`
- `ToolResult`
- `ToolContext`

First-batch tool directions:

- File reading and search
- File writing and editing
- Child process execution
- Web search and fetch
- Internal todo / task tools

Concrete tool contracts get a separate design.

### 6.4 Provider

Provider is a capability-first model adaptation boundary. core does not read a specific vendor SDK, private HTTP fields or model branches.

Design constraints:

- Provider/model capabilities need explicit probing or declaration.
- Tool calling, structured output, streaming, reasoning, cache, parallel tools, token limits and retry strategy all belong to capability design.
- Model config is only responsible for selection and user overrides and does not carry all behavior branches.
- Provider errors need normalization while keeping the original cause.
- A provider adapter must support trace, cancellation, timeout and audit.

Candidate names:

- `ProviderAdapter`
- `ProviderCapabilities`
- `ModelCapabilities`
- `ModelPort`

The current base model capability contract has been split out in `model/README.md` and landed as the `ModelCapability` / catalog
query interface, the adapter default strategy and the core runtime consumption path. The full stable schema of `ProviderCapabilities`
is still to be finalized, especially provider-level capabilities such as network, cache, parallel tool and retry budget.

### 6.5 Permission and Mode

Permission is responsible for collaboration mode, approval policy, risk policy and audit policy. It does not directly implement file system, network or child process isolation.

Design constraints:

- Permission decisions must be turned into events.
- Auto-approval cannot bypass schema validation, the adapter contract, audit events or high-risk rules.
- Modes such as Plan, Build, Yolo and Auto are inputs to the permission policy, not if branches scattered everywhere.
- The tool catalog does not change with mode; mode only affects the decision after a tool call reaches the permission gate, so that changes to the tools schema do not break the provider cache.
- The sandbox is an independent boundary that permission can combine with, but they must not be merged into one concept.

Current P0 mode semantics:

| Mode | Permission behavior |
| --- | --- |
| `plan` | Allows tools with `readOnly=true` and `destructive=false`; rejects workspace/git/system/network writes and other non-read-only tools. |
| `build` | Default mode; read-only tools are allowed directly, and tools with side effects, destructive or high-risk tools go to `ask`, waiting for the later UI/SDK approval chain to take over. |
| `yolo` | Skips permission prompts and `allow`s directly; still does not skip the tool registry, schema/adapter contract, trace and audit. |
| `auto` | Reserved mode, not implemented yet; if configured into the runtime, permission explicitly rejects it and writes a debuggable reason. |

A permission decision must carry `mode`, `toolName`, `riskLevel`, `sideEffectScope`, `decision`, `ruleId` and a user-readable `reason`, and a structured debug log is recorded at the tool executor. The log records only an input summary; a `permission_requested` event that needs approval may carry the original input for the UI to display.

Candidate names:

- `PermissionPort`
- `PermissionService`
- `PermissionResult`
- `CollaborationMode`
- `ApprovalPolicy`
- `RiskPolicy`

### 6.6 Hooks

Hooks are extension points, not a hidden global event bus.

Design constraints:

- Hooks must have explicit phase, input, output, timeout, cancellation and error policy.
- Hook side effects must go through adapters.
- Hooks must not implicitly modify core internal state.
- Hook results need to be observable.

Candidate names:

- `Hook`
- `HookRunner`
- `HookPhase`

### 6.7 Subagent and Mailbox

Subagent and Mailbox are a durable lifecycle, not an in-memory Map.

Design constraints:

- Spawn, state changes, message delivery, ack, failure, cancellation and recovery must all be turned into events.
- The mailbox is point-to-point communication and does not introduce a global Event Bus.
- Messages need capacity limits, expiry policy, duplicate-delivery protection and failure propagation.
- A child agent inherits the parent agent's trace, workspace scope and permission policy, but permission requests still need to be explicit events.
- The spawn guard must prevent runaway recursion.

Candidate names:

- `SubagentRuntime`
- `SubagentRecord`
- `SubagentPolicy`
- `Mailbox`
- `InterAgentMessage`

Concrete lifecycle, backpressure and recovery strategy get a separate design.

### 6.8 Compact and Rewind

Compact manages context compression of the current session. Rewind manages rollback semantics. They share session state but are not the same.

Design constraints:

- The compact boundary is auditable state, not a pure in-memory marker.
- Rewind must not physically delete history.
- Prompt building needs to understand the context boundary after compact.
- Compact, snapshot and rewind must work together with the event store, projection and artifact.

Candidate names:

- `CompactBoundary`
- `RewindPoint`
- `SessionStateManager`

Concrete boundary fields and the recovery strategy get a separate design.

### 6.9 Memory

Memory is the long-term memory system across sessions. It is different from Compact.

Design constraints:

- Compact is single-session context compression.
- Memory is cross-session knowledge extraction, retrieval, merging and expiry.
- Memory extraction must be switchable off, observable and traceable to its source.
- Memory must not leak private or sensitive content by default.
- Memory injected into the prompt needs an explicit priority and token budget.

Candidate names:

- `MemoryPort`
- `MemoryPipeline`
- `MemoryEntry`
- `MemorySource`

Concrete extraction strategy, confidence, expiry strategy and merge strategy get a separate design.

### 6.10 Skill

Skill is a domain concept core can understand, but the loading source belongs to the adapter.

For implementation-level planning see [Skill Integration Plan](./skill.md).

Design constraints:

- Skill triggers, instructions and dependencies need a schema.
- Skill loading must not bring file system details directly into core.
- The relationship between skill and tool, MCP and plugin needs to be settled through capability declarations.

Candidate names:

- `Skill`
- `SkillLoader`
- `SkillTrigger`

### 6.11 Sandbox

Sandbox is an independent port and is not merged with Permission.

Design constraints:

- The sandbox provides execution isolation or policy enhancement.
- Permission decides whether to allow, the sandbox decides how to isolate or constrain.
- Sandbox errors need to be structured and keep the underlying cause.
- Sandbox capabilities may vary by platform and must be probeable.

Candidate names:

- `SandboxPort`
- `SandboxPolicy`

### 6.12 File Watcher

File Watcher is a hinting mechanism, not a correctness mechanism.

Design constraints:

- The watcher is used to remind the session that a user or external process modified a file.
- Watcher events cannot replace pre-write validation.
- File write correctness is the responsibility of the file write adapter's re-read, revision/hash, locks and structured errors.
- Cross-platform differences of the watcher are handled by the adapter.

Candidate names:

- `FileWatcher`
- `FileChangeEvent`
- `FileReadState`

---

## 7. External I/O Boundary

All external side effects must converge on adapters and must not be scattered in business modules.

### 7.1 File System

File system capabilities must be exposed through a unified port and adapter.

Design constraints:

- Path handling uses Node's standard cross-platform facilities.
- Do not hand-write path separators, absolute path prefixes, temp directories or line endings.
- A stale write must be handled before writing.
- Atomic writes, permission errors, symbolic links, case sensitivity, BOM, line endings and Windows rename behavior must be part of the adapter contract.

Candidate names:

- `FileSystemPort`
- `FileWriteAdapter`

### 7.2 Child Processes

Child process execution must go through a unified execution adapter.

Design constraints:

- Prefer the argument array form.
- Avoid shell string concatenation.
- Consider Windows `.cmd`, `.exe`, paths with spaces, environment variable case and shell differences.
- Support timeout, cancellation, output truncation, streaming output, exit code normalization and permission audit.

Candidate names:

- `ExecutionPort`

### 7.3 Network

Network capabilities all go through an `HttpClient`-style boundary. Provider, MCP, web fetch, remote config and telemetry do not each invent their own network behavior.

### 7.4 Artifact

artifact carries large results, attachments, downloaded files, model stream fragments, tool output and traceable references.

Design constraints:

- The model context receives only summaries and references.
- An artifact needs a hash, a source, a permission scope and a lifecycle.
- The physical structure of artifact storage is not defined in v2.

---

## 8. Multi-Session Parallel Execution

Spark CLI needs to treat session, message, tool call, permission, checkpoint, queue and pending state as first-class objects.

### 8.1 Session Isolation

Each session has its own event stream, projection, file read baseline, pending permission and runtime state.

Design constraints:

- Sessions do not share in-memory truth.
- Communication between sessions passes only hints or requests.
- Access to shared resources must be coordinated through an adapter or manager.
- Fork, resume, rollback and concurrent sessions must all preserve trace.

Candidate names:

- `SessionManager`
- `SharedStateHandle`
- `SessionMailbox`

### 8.2 Write Conflicts

Write conflicts are a P0/P1 problem and cannot be left until later.

Design constraints:

- Reject a stale write by default; do not auto three-way merge.
- Read records a sufficient file baseline; a truncated read cannot authorize a full-file write.
- Edit, Write and Patch re-read and validate the current file before writing.
- A per-path lock only solves interleaving within one process and is not the basis of cross-process correctness.
- Changes by the user, the IDE, formatters and other processes must be found by re-reading before the write.

### 8.3 Watcher and Concurrency

The watcher only gives context hints. Real concurrency safety is carried jointly by the file write adapter and the session event state.

---

## 9. Error Handling and Observability

Errors are first-class design objects.

Design constraints:

- Low layers throw structured errors upward by default.
- Catch only when you can recover, retry, degrade, add context, or format at the CLI boundary.
- A wrapped error must keep the original cause.
- Do not rely on error text for flow decisions.
- The CLI entry layer outputs user prompts uniformly and sets the exit code.
- Tests must cover key failure paths.

Observability keeps an entry point from the first version:

- model request
- context composition
- token/cost
- tool call
- permission
- external I/O
- queue/backpressure
- retry
- compact/rewind
- provider capability
- session recovery

---

## 10. Implementation Order

The implementation phase only defines the review order and does not fix interface details.

### Phase 0：Protocol Baseline

Goal: build a minimal contracts package, execution context, error model, event semantics and adapter port placeholders.

Key outputs:

- First version of `contracts/`.
- `TraceContext` and the execution context boundary.
- Direction of error types and error codes.
- Scope of session event semantics.
- Base port names and responsibility notes.

### Phase 1: Bootstrap and Base I/O

Goal: let the CLI start under a unified assembly path and converge external I/O on adapters.

Key outputs:

- `bootstrap` composition root。
- Config loading path.
- Logger and trace propagation.
- Minimal event store implementation.
- Minimal usable versions of the file system, execution, http and artifact adapters.

### Phase 2: Session and Agent Runtime

Goal: build a recoverable, event-driven turn loop.

Key outputs:

- A minimal closed loop of session create/resume/fork.
- Event reducer and projection.
- Model streaming turned into events.
- Tool call lifecycle turned into events.
- Interrupt, cancel and crash recovery.

### Phase 3: Deepening the Tool / Provider / File Contracts

Goal: pull out the boundaries most likely to leak details and design them separately.

Key outputs:

- Detailed design of the Tool Contract.
- Detailed design of Provider / Model Capability; the model capability catalog mainline has landed, and the provider-level stable schema
  is still being finalized.
- Detailed design of FileWriteAdapter.
- Validation of the first batch of tools: Read / Edit / Write / Bash.
- Cross-platform file and child process failure path tests.

### Phase 4: Permission, Mode and Security Boundary

Goal: connect user authorization, auto mode, risk policy, sandbox and audit into one unified flow.

Key outputs:

- permission event lifecycle。
- collaboration mode。
- approval policy。
- sandbox port spike。
- High-risk tool policy.

### Phase 5: Advanced State and Concurrency

Goal: complete complex agent scenarios.

Key outputs:

- subagent lifecycle。
- durable mailbox。
- compact boundary。
- rewind。
- multi-session。
- file watcher。

### Phase 6: Extensions and Ecosystem

Goal: connect external extensions while keeping capability and permission under control.

Key outputs:

- hooks。
- skills。
- MCP / Spark app-server。
- plugin capability。
- metrics and telemetry.
- memory pipeline。

---

## 11. Key Design Decisions

### 11.1 Core Does Not Depend on Infra

core must be testable on its own. Provider, MCP, SQLite, the file system, the network and child processes must not leak into the business state machine.

### 11.2 Session Event Is Truth

Resume, fork, rollback, pending permission, streaming part, tool lifecycle and crash recovery all depend on event facts. A projection can be rebuilt; in-memory objects cannot be a source of truth.

### 11.3 No Global Event Bus

A global bus hides dependencies, ordering and failure propagation. Cross-agent or cross-session communication uses an explicit mailbox, command or projection hint.

### 11.4 Provider Capability First

Provider differences are more than model names. Tool calling, structured output, streaming, reasoning, cache, parallel tool, token limits and error shapes all need to be capability-based.

### 11.5 Tool Contract Must Be Audit-Friendly

A tool is more than a function call. It is a combination of permission, audit, cancellation, recovery, output management and side-effect boundary.

### 11.6 File Watcher Is Not a Lock

A watcher can only hint at file changes. Write correctness must be guaranteed by re-reading before writing, revision/hash, locks and structured errors.

### 11.7 Architecture Defines Constraints First, Not All Interfaces Up Front

v2 deliberately does not fix fields and methods. Interfaces should be shaped jointly by implementation feedback, failure paths, cross-platform validation and real tool integration.

---

## 12. Detailed Designs Still to Be Split Out

The following must be split into independent design documents or implementation RFCs. Completed RFCs stay in this section so that later automation does not treat the same capability as a gap to implement again.

Split out and landed:

- Tool Contract: see `tool/README.md` and `tool/*.md`. As of the 2026-05-07 check, the public contract, built-in tool declarations, registry projection, executor/scheduler consumption, output schema validation and artifact result budget have a closed loop of code and tests.
- Provider / Model Capability: see `model/README.md`. As of the 2026-05-07 check, `ModelRef`, provider-neutral request/result, the `ModelCapability` catalog, adapter default policy, config override projection, the AI SDK registry/runner and the core runtime model loop have a closed loop of code and tests; provider-level network/cache/parallel-tool/retry budget has not yet been promoted to a stable capability schema.

Still to be split:

- Provider Capability stable schema（network / cache / parallel tool / retry budget）
- FileSystem / FileWriteAdapter
- Execution Adapter
- Session Event schema
- EventStore storage schema
- Projection rebuild strategy
- Permission / Mode / Risk Policy
- Sandbox Port
- Subagent / Mailbox lifecycle
- Compact / Rewind
- Memory Pipeline
- Config schema and subscription
- Transport / RPC Protocol
- MCP / Spark app-server integration
- Metrics / Observability

Every detailed design must include:

- Goals and non-goals.
- Candidate contract names.
- runtime schema。
- Error types.
- Permission and side-effect scope.
- Timeout, cancellation and retry semantics.
- Cross-platform notes.
- Minimal implementation plan.
- Execution feedback record.
- Conditions for promotion to a stable contract.

---

## 13. Current TODO

- [x] Build the repo structure (packages/contracts, adapters, bootstrap)
- [x] Confirm the responsibilities of each layer and write them into the design
- [x] Agent Loop submodule design (see `loop/architecture.md`)
- [x] Agent Loop implementation plan (see `loop/plan.md`)
- [x] M1: Base data structures (contracts/interfaces, contracts/events)
- [x] M2: Event and EventReducer
- [x] M3: Turn state machine
- [x] M4: Tool Scheduler
- [x] M5: Agent Runtime skeleton
- [x] Tool Contract RFC (see the implementation check in `tool/README.md`)
- [x] Provider / Model Capability RFC base implementation (see the implementation check in `model/README.md`)
- [ ] Provider Capability stable schema（network/cache/parallel tool/retry budget）
