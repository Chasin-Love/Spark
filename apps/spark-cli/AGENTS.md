# Agent Instructions

This is a TypeScript Node.js Coding Agent CLI that supports mainstream models and operating systems. General task boundaries, specs, verification and commit conditions follow the [root AGENTS.md](../../AGENTS.md); this file adds CLI-specific rules. The Node version follows the repo's [mise.toml](../../mise.toml).

## Working Rules (Most Important)

- The CLI spec lives in `apps/spark-cli/docs/design/v2/`; new features and behavior changes update it first, and bugfixes and pure refactors are judged by the root rules. Code and doc paths below that do not start with `apps/spark-cli/` are relative to this directory.
- Before changing any tool (adding, deleting, schema, permissions, execution, prompt, adapter, events, UI/V4 projection, etc.), you must first read and update `docs/design/v2/tool/00-tool-change-chain.md` and check the end-to-end chain.
- Next, test cases are critical, and can prove whether the result meets expectations.
- Feature docs are updated to the final behavior, reusing existing specs; bugfixes leave a trail with regression evidence, and non-obvious root causes and anti-regression constraints are left as comments at the fix point.
- An agent-friendly project: leave logs or interfaces so an agent can take over operation completely.
- Long-running tasks first: the core agent loop is by default designed for complex tasks that can run sustainably, and does not use the number of tool calls as a hard stop. Resource and safety boundaries should be carried by explicit conditions such as automatic compact on token/context limits, user cancellation, permission denial, tool timeout, output truncation and provider retry limits.
- A single source file has a default limit of 800 lines. Confirmed existing over-limit files are registered precisely as line-count warnings in the root `.oxlintrc.json`; do not split mechanically just to satisfy the line count, and refactor only when separating responsibilities really helps. Other checks are still strictly enforced.
- Constants such as strings and numbers should be extracted into named variables or constants, and literals should not be scattered directly in business logic, so they can be changed in one place and maintained uniformly.
- When changing the database schema you must sync with the CLI owner and design the migration carefully.
- Keyboard operation first: core logic can all be reached by keyboard. Mouse operation is an added capability.

## Tool Rules

- Before interacting with the operating system, consider supporting Windows, Mac and Linux at the same time.
- Keep the default release path as the standard Node.js CLI packaging.
- The project's own environment variables uniformly use the `FORGE_` prefix, but do not add environment variables casually; before adding one, its purpose, priority, error behavior and test coverage must first be defined in a spec under `docs/design/v2`, and anything that can be expressed with a config file, CLI argument or session config should preferably not be made an environment variable.

## Cross-Platform Compatibility Principles

- All features by default must be designed for Windows, macOS and Linux at the same time; do not implement only for the behavior of the current development machine's system.
- For path handling prefer the cross-platform APIs of the Node.js standard library such as `path`, `url` and `fs`, and do not hand-write path separators, absolute path prefixes, line endings or temporary directory locations.
- When running external commands prefer the argument-array form of `child_process.spawn` / `execFile`, avoiding reliance on shell string concatenation, POSIX-only syntax, pipes, redirection or built-in commands.
- When calling system commands, editors, shells, package managers or executables, consider Windows `.cmd` / `.exe`, paths with spaces, argument escaping, environment variable case and shell differences.
- File system logic must consider differences in case sensitivity, permission models, symlink support, executable bits, line endings and path length limits.
- Terminal interaction must be based on capability detection rather than assuming fixed terminal features; color, TTY, Unicode, interactive input, window size and signal handling all need a non-interactive or degraded fallback.
- Anything involving user directories, cache directories, config directories, temp directories and project directories should be obtained through explicit cross-platform resolution logic, without hardcoding Unix-style directory structures.
- When adding system-interaction capabilities, add or update tests that cover cross-platform differences; for behavior that cannot be verified on the current system, state the remaining risk in the implementation and the notes.

## Module Boundaries and Interface Contracts

- Interaction between modules must go through explicit, limited, stable interfaces.
- Each module should be understandable, testable and replaceable on its own, and expose strict type declarations, interface definitions or schema declarations.
- Modules are not coupled directly to each other's implementations, but dispatch each other through standardized contracts. A caller should not depend on the callee's internal implementation, directory structure, implicit global state or undeclared conventions.
- The contract a module exposes should clearly describe capability, input, output, error shape, state changes and side effects.
- When data crosses a process, storage, network, plugin, tool-call or LLM boundary, prefer a schema description that can be validated at runtime, not just TypeScript types.
- When adding interaction between modules, first complete the interface contract, then implement the concrete logic.

## Converging External I/O Boundaries

- All external side effects must be observable, approvable, cancelable, retryable, queueable, auditable and testable in a unified way. Business logic only expresses intent and does not touch the outside world directly.
- All external I/O must converge into a clear infrastructure layer or adapter, including network requests, file system reads and writes, subprocess calls, environment variable reads, terminal input and output, cache, database, system clipboard and external service access.
- Except for the entry layer, infrastructure layer and adapters, business modules must not directly call low-level I/O APIs such as `fetch`, `http`, `fs`, `child_process` and `process.env`, and should depend on interfaces, services or adapters defined within the project.
- An I/O adapter must expose a stable type declaration or schema, stating input, output, error types, timeout, cancellation, retry semantics, idempotency and side-effect scope.
- Network access should go through a unified request entry, making it easy to manage timeout, retry, backoff, authentication, proxy, custom certificates, rate limiting, logging, auditing and error normalization centrally.
- File reads and writes should go through a unified file system entry, making it easy to manage atomic writes, concurrency control, temporary files, queued writes, permission errors, path normalization and cross-platform differences centrally.
- Subprocess execution should go through a unified execution entry, making it easy to manage sandbox, permission approval, environment variables, timeout, cancellation, output truncation, streaming output and exit code normalization centrally.
- When an I/O operation needs to be made asynchronous, queued, retried, degraded or audited, this should be handled in the I/O boundary layer, and these mechanisms should not be scattered into business logic.

## Tool and Side-Effect Contracts

- Every tool should declare a clear `inputSchema`, `outputSchema`, whether it is read-only, whether it is destructive, whether it is concurrency-safe, maximum output size, timeout, cancellation semantics and permission requirements.
- A tool's side-effect scope should be declared explicitly, for example `none`, `workspace`, `git`, `network`, `system`. The permission system, sandbox and approval flow should read these declarations, and not depend on guesses at the call site.
- Tools with side effects should declare idempotency and recovery strategy where possible, to make later retry, rollback, queued execution and failure recovery easier.
- Large tool results should not be fed straight back into the model context; they should be written to disk or go into artifact/storage, returning only a summary, preview and traceable reference.
- External extensions such as MCP, plugin and subagent must be connected through capability declarations, schema validation, namespace isolation and permission convergence, and should not directly gain the internal module implementation's capabilities.

## Sessions, Configuration and Observability

- A coding agent CLI should treat session, message, tool call, permission, checkpoint, queue and pending state as first-class state objects, supporting recovery, forking, rollback and concurrent sessions.
- The TUI is only responsible for input collection, layout rendering and transient interaction state, such as the cursor, input box, scroll position and the current popup selection; business state such as session, mode, model, tool, todo, permission and checkpoint must not be stored in the TUI layer, and must be stored by server/bootstrap/core/session and delivered through explicit interfaces or session events.
- Collapse/expand indicators in the TUI uniformly use `+`/`-` (`+` for collapsed, `-` for expanded), and do not use `v` and `>`.
- Confirmation, selection, input, progress, error recovery and other capabilities related to user interaction should be designed for the TUI and Spark Protocol V4 clients as stable interaction request/response interfaces or session events; different clients are only presentation and transport adaptation layers, and the interaction flow should not be hardcoded into a single frontend.
- All task execution must carry a propagatable `traceId`. By default `traceId` corresponds to the complete task chain of one top-level session, and child sessions, subagents, retry tasks, background queue tasks and asynchronous I/O created within a session should all belong to the same `traceId`.
- `traceId` sits above `sessionId`; `sessionId`, `turnId`, `messageId`, `toolCallId`, `spanId`, `parentSpanId` and so on should be structured child identifiers under `traceId`, used to reconstruct the complete call chain.
- All modules, services, adapters, tool runtimes, provider clients, I/O adapters and permission judgment logic should receive and keep passing on the unified execution context, and must not drop, overwrite or temporarily generate an unrelated `traceId` midway.
- Any asynchronous task, tool call, external I/O, cross-module call or child session that cannot be associated with a `traceId` is considered unobservable behavior and should not be introduced.
- Providers, models, MCP, storage, network proxies and certificates should all be connected through adapters; session-core should not hardcode a specific vendor, transport protocol or deployment environment.
- Configuration needs clear layers and priority, for example system, user, project, session, CLI arguments and environment variables; security-related configuration should be traceable to its source.
- Embrace the `.agents Protocol` and the `AGENTS.md` convention; in later design, especially for capabilities such as config discovery, config reading and priority resolution, compatibility with the `.agents Protocol` is required by default.
- Keep debugging and observation entry points from the first version, covering model requests, context composition, token/cost, tool calls, I/O, permission judgments, retries, queue backlog and queue drops.
- Logs, traces and debug output should avoid leaking secrets, tokens, private data and complete user content; when highly sensitive information is needed it must explicitly go through a controlled debug path.

## Error Handling First

- Errors are first-class design objects. When adding a feature, first consider the failure path, error ownership, propagation and the final user-facing message.
- By default let errors bubble up until they reach the layer that is really able to handle them. Do not casually swallow errors in low-level modules, only log and continue, or convert errors into plain strings early.
- Catch an error only when it can be recovered from, retried, degraded, supplemented with context, converted into a user-actionable message, or when at the CLI entry boundary.
- When throwing or wrapping an error, keep the original cause and add the necessary context, to avoid losing the call chain and system error information.
- Users can perceive the state deep in the system; error, waiting, retry, permission, model, tool and I/O states should all be exposed up the call chain to user interfaces such as the CLI/TUI, while avoiding leaking secrets, private data and the complete raw content.
- Low-level business modules should not directly call `process.exit`, print errors directly to the terminal, or decide the final exit code; the CLI entry layer is responsible for formatting errors uniformly, printing messages and setting the exit code.
- Do not rely on error text for flow decisions; when error types must be distinguished, use stable error types, error codes or structured fields.
- Tests should cover key failure paths, especially common CLI errors such as missing configuration, insufficient permissions, network failure, file system exceptions, invalid user input and external command failure.

## Commit Rules

- Create a separate commit for each feature-level change.
- Do not mix unrelated features, refactors, dependency updates and formatting changes in the same commit.
- Keep commits small enough to be reviewed independently.
- When a feature's change involves multiple files, commit those files together.
- If a task needs multiple feature-level changes, split it into multiple separate commits in the order they should be reviewed.

## Verification

The following commands run from the z-code repo root; if you are already in `apps/spark-cli`, omit `--dir apps/spark-cli`.

- For CLI code changes, besides the root verification matrix, run `pnpm --dir apps/spark-cli typecheck`, `pnpm --dir apps/spark-cli lint`, and the tests of the affected CLI packages and callers. Use the CLI's own package scripts / Turbo to select the scope, and the root `pnpm test:unit:affected` cannot substitute for this.
- When the impact scope cannot be determined reliably, or when changing CLI public config or test infrastructure, run `pnpm --dir apps/spark-cli test`. Do not rerun after the necessary checks pass; for pure docs, environment blockers and commit conditions all follow the root rules.
