## Core principles

- Before adding or changing behavior, update the matching spec first; create the directory if it does not exist. Settle the product rules, state owner, interface and acceptance scenarios before writing code.
- The checked-out source, `package.json` and the architecture policy are the source of truth. Documentation lists only the features, commands and files this repository provides; when a feature is removed, clean up the references to it in instructions and skills.
- When locating a problem, investigate the cause first unless a code change is explicitly requested. Use source, logs and runtime evidence, and separate confirmed causes from hypotheses still to be verified.
- Keep local changes that are unrelated to the task. Do not restore removed modules or internal dependencies on your own.

## Commands and repository layout

Before starting work, run `node scripts/check-workspace-freshness.mjs` to check the baseline. The Node version is set by `mise.toml`.

Run these commands from the repository root:

| Purpose                     | Command                                                              |
| --------------------------- | -------------------------------------------------------------------- |
| Type check                  | `pnpm typecheck`                                                     |
| Lint                        | `pnpm lint` / `pnpm lint:fix`                                        |
| Format check                | `pnpm fmt:check`                                                     |
| Desktop development         | `pnpm dev:desktop`                                                   |
| Web development             | `pnpm dev:web`                                                       |
| Pre-commit check            | `pnpm verify:pre-push` (workspace, lint, schema and architecture checks) |
| Architecture check          | `pnpm architecture:check --changed`                                  |
| Module reading pack         | `pnpm architecture:context <module-id>`                              |
| Unused dependencies/exports | `pnpm knip`                                                          |
| Export reference lookup     | `pnpm dep:refs --list-exports <file>`                                |

App business unit tests are retired. Do not add or restore App business unit test/spec files or `contract.test.ts`; CLI, CUA, E2E, browser acceptance and engineering gate tests are kept. Engineering Vitest runs with `pnpm test:engineering <file>`. A push automatically runs `pnpm test:engineering:affected --scope push`. CLI and CUA use each package's own entry point and do not run everything by default. For scope see the [test spec](docs/testing/unit-test-quality.md); for the push contract see the [pre-push notes](docs/testing/pre-push-hook.md).

The test entry point is whatever the target package's current `package.json` and actual test files say. Do not assume a unified unit-test or E2E command exists.

- `packages/desktop`: Electron main, host, renderer.
- `packages/web`, `packages/server`: Web client and server.
- `packages/ui`: shared React components, hooks and Zustand stores.
- `packages/services`: business services; `packages/rpc`: RPC framework.
- `packages/shared`: shared protocol and types; `packages/client`: Agent client SDK.
- `apps/spark-cli`: Agent CLI and runtime.
- `CONTEXT.md`: plugin store domain vocabulary; read it before changing the related UI.
- `DESIGN.md`: UI design guidelines; read it before changing the UI.

## Implementation and verification

- For code changes use `.agents/skills/architecture-governance/SKILL.md`: run the architecture check first, then read the controlled context of the target module.
- Avoid duplicate state and multiple write paths. Name the single owner, interface, dependency direction, event order and idempotency boundary. Do not hide a synchronization problem with a timeout.
- For App behavior changes, update the spec first and decide the E2E, browser acceptance or repeatable runtime scenario. For interaction changes, maintain the E2E before changing the implementation. For engineering tools and CLI/CUA, add the regression test first. Actually run the needed verification; if it was not run or the environment limits it, say so honestly.
- When fixing a bug, explain the cause and the basis for the fix in a code comment. When a design flaw is found, align with the user first instead of adding more fallback branches.
- A PR description must state the background, the design intent and the behavior before and after. For a bugfix, state for each item the trigger scenario, the root-cause evidence, the fix mechanism and the regression check, and link existing tickets where possible. Mark an unconfirmed root cause or introducing commit as unconfirmed; do not infer attribution from module or time proximity.
- For designs involving state, timing, remote or async synchronization, use a diagram showing the owners and the event order.
- Always run `pnpm typecheck` and `pnpm lint`, report the real result, and never report an existing failure as a pass.
- After changing React components or hooks, run `pnpm lint` (Oxlint) and check `react/exhaustive-deps` and `react/rules-of-hooks`. Review the diagnostics for missing, extra and unstable dependencies and call positions that are new in this change or related to it. Do not ignore them because they are only warnings or the exit code is 0, and do not mechanically add whole-object dependencies or disable the rule. For files ignored by the root config, run the extra scan described in [React Hooks lint](docs/testing/react-hooks-lint.md); rendering problems still need runtime verification.
- Use async file and network IO; cross-package imports go through public entry points and follow the existing path aliases.
- Forbidden: UI calling Repo directly, Service referencing a concrete Runtime implementation, importing implementation details across domains, and circular dependencies.

## UI and platform boundaries

- Follow `DESIGN.md`, reuse existing components, and take care of layout, interaction, themes and internationalization on both desktop and mobile Web.
- Components reach services through `packages/ui/src/hooks/`; platform operations go through `IPlatformService` (`packages/shared/src/platform.ts`) and do not call `window.forge` directly.
- Handle differences between Desktop, Web, local and remote environments through dependency injection, and cover Windows, macOS and Linux.
- Zustand state lives in `packages/ui/src/store/`. For fields synced by broadcast, such as theme and language, prevent feedback loops; local UI state must not be mistaken for server facts.
- Files in hooks that contain JSX use `.tsx`.

## Process, protocol and remote control

- The Desktop app talks to the Agent over stdio. When the protocol changes, update `packages/shared/src/forge-protocol/index.ts` too, with strict types and runtime validation.
- Main handles windows, native operations, process scheduling and message forwarding. It does not hold task/session business state.
- Each window uses one window-scoped Local Host; local workspaces share that Host. Remote workspaces are managed by the connection registry inside the window; no separate Desktop Remote Host is created.
- Mobile remote control connects to the existing Host attachment of the desktop and reuses the session runtime; no separate Agent, Local Host or remote session is started for the phone.
- The Desktop `desktop-continuous` live link and the mobile `web-remote-replayable` recovery link must be kept clearly apart. When changing stream, snapshot, queue or reconnect, verify both semantics.
- The external relay and Main only do authentication, pairing, heartbeat, forwarding and attachment scheduling. They do not store business state such as task queues or snapshots.
- Accepted busy/running input is admitted serially by the CLI/runtime `CommandInbox`; the Renderer keeps only the uncommitted draft and the pending optimistic overlay, and the Host owner/lease handles routing.
- Keep the owner/lease, cross-Host routing and stale-run protection. Do not remove a boundary check based on a single code path.

## Workspace Identity

- `workspaceIdentity` is for identity isolation; `workspacePath` is for file operations, command cwd, Git and path display.
- The identity key is always `workspaceIdentity?.trim() || workspacePath`, used for de-duplication, binding, caches, queues, persistence and request correlation.
- Remote links pass `workspaceIdentity` and `remoteSessionId` all the way through and must not match by path alone.
- New interfaces keep the local path fallback; remote identity reuses the existing construction and parsing helpers, and business code must not hand-write the format.

## Logging

- The UI uses `packages/ui/src/logger.ts` and does not use `console.log` or `window.forge?.log` directly.
- Agent/session/runtime services log with `createServiceLogger(scope)` (`packages/services/src/logger/serviceLogger.ts`).
- `debug` is for high-frequency diagnostics such as raw protocol data, streaming chunks and per-item tool updates, and is not written to disk in production.
- `info` is for production-safe events such as process and session lifecycle, permission results and one-time initialization.
- `warn` is for recoverable exceptions; `error` is for unrecoverable errors such as crashes, handshake failures and lost authentication.
- Never write credentials, real user data or internal service addresses into logs, examples or commits.
