# Official Command Endpoint

## Goal

Let the command-line tools shipped in official plugins (today only `forge-site` from the Spark Sites plugin) call the Spark API with the signed-in user's identity, without the tool ever holding a credential.

A command runs in the session's Bash. Every process in that session can read its environment, so a Spark JWT or MaaS JWT placed in the env could be copied by any other command. The agent therefore keeps the credentials and acts as a narrow proxy. The host-side resolution and protocol are specified in `docs/coding-plan/forge-official-plugin-command-auth-spec.md` at the repository root.

## Layering

- Module: `cli-official-command-endpoint` (`packages/bootstrap/src/official-command-endpoint/`, adapters layer). Its public surface is `contract.ts` and `index.ts`.
- `forge-protocol-entrypoint.ts` creates one endpoint per agent process, wires its identity source to `createOfficialCommandAuthHeadersPort` (the reverse request `interaction/requestOfficialMcpAuthHeaders` with `consumer: "plugin-command"`), and closes it on shutdown.
- `create-app.ts` wraps each session's `ExecutionPort` with `withOfficialCommandEnv`, so foreground and background Bash runs carry the session's endpoint env. It passes the session's workspace (`workingDirectory` and `runtimeConfig.memory.workspaceIdentity`, the same pair the session's MCP connections use) to `envForSession`.
- The wrapper layer keeps the underlying background capability through the capability interfaces and detection functions exposed by `@spark/core` (`supportsBashBackgroundLifecycle`, `supportsBackgroundTaskWaiter`). Both the explicit-background and timeout-to-background requests of `runBashWithBackgroundLifecycle` go through the same environment injection function, and `waitForBackgroundTask` is passed through as is; the mode, execution options, results and errors are passed as is, and when the underlying layer does not support a capability that method is not exposed. Background state is still managed only by the original executor.
- Regression evidence: both capabilities are outside the `ExecutionPort` interface, and omitting them raises no type error. When `runBashWithBackgroundLifecycle` is omitted, `officialCommandEnv` is wired unconditionally in the agent process, so the explicit-background Bash of every session throws `ConfigurationError` (`ExecutionPort does not support the Bash background lifecycle`), and timeout-to-background falls back to an ordinary foreground run, with neither a task id nor a completion notification; when `waitForBackgroundTask` is omitted, background tracking falls back to 1-second polling, and the completion notification arrives later than the next model request of the same tool-loop round.
- Outbound requests use `createMcpTransportFetch`, the same network policy (proxy, CA) as HTTP MCP.

## Environment variables

| Name | Value | Set by |
| ---- | ----- | ------ |
| `SPARK_OFFICIAL_ENDPOINT` | Endpoint address: a Unix domain socket path on macOS/Linux, a named pipe (`\\.\pipe\forge-official-<pid>-<random>`) on Windows | Agent, per execution request |
| `SPARK_OFFICIAL_ENDPOINT_TOKEN` | Random per-session token (32 bytes, base64url) | Agent, per execution request |

- Precedence: the agent's execution overlay always wins over a value already in the request's `env.set`. Both keys are in the sanitized runtime env list, so values inherited from the agent's own parent process are dropped and never reach commands.
- Requests with `env.base: "empty"` are intentionally clean and get neither key.
- The endpoint starts listening lazily on the first `envForSession`. If it cannot start, the command still runs without the keys and the warning `forge_protocol.official_command_endpoint.env_unavailable` is logged.
- A command that finds either key missing must fail as "not signed in / not inside a Spark session". `forge-site` exits with code 2 and error `UNAUTHENTICATED`.
- No config file or CLI flag controls these values; they exist only to hand a session-scoped capability to child processes.

## Request handling

```text
command ──Bearer <session token>──▶ endpoint
  token unknown ─────────────────────────▶ 403, error header "invalid"
  path not under an allowed prefix ──────▶ 403, error header "invalid"
  host identity: unavailable or throws ──▶ 401, empty body, error header "unauthenticated"
  host identity: other failure ──────────▶ 502 "auth"
  forward to <Spark API origin><path> ───▶ fetch error ─▶ 502 "network"
                                        └▶ stream status, headers, body back
```

- The identity request carries the workspace recorded for the token's session, with `workspaceKey = workspaceIdentity || workspacePath`. The host routes the request by this workspace to a workspace the CLI owns, so it must never be the agent process cwd: a shared CLI (`shared-local-tasks`) runs in a directory that is not a workspace, and the host rejects such requests. The workspace only routes and audits the request; the identity is the host's global sign-in, so a session in workspace A can still deploy a stage directory from project B.
- When the reverse request throws (the host rejects it, or the transport fails), the port answers `official_auth_unavailable` and logs the warning `forge_protocol.official_command_endpoint.auth_request_failed` with the error message and `workspaceKey`.
- Allowed prefixes are `OFFICIAL_COMMAND_ROUTES` in `contract.ts`: only `/api/v1/sites` for plugin `forge-site`. A prefix matches on a path-segment boundary. The path is normalized by URL parsing first, so `..` segments cannot escape the prefix.
- Only `accept`, `content-type` and `content-length` are taken from the command. Identity headers come from the host for every request and are never cached; `X-Forge-App-Version` is set by the agent. Client-supplied `Authorization`, `Cookie`, `X-Bigmodel-*` and similar headers are dropped.
- The request body is streamed (`duplex: "half"`) with the original `content-length`. When an HTTP proxy is configured, the proxy fetch buffers the body.
- Response headers `connection`, `content-encoding`, `content-length`, `keep-alive`, `set-cookie`, `transfer-encoding` are dropped. The body is streamed with backpressure. If the upstream fails midway, the command's connection is destroyed so the command sees an incomplete response.
- Endpoint-generated errors use the forge-server envelope `{code: 2007, msg, data: null, logid: ""}` with header `X-Forge-Official-Endpoint-Error: invalid | auth | network`. The bare 401 carries the same header with `unauthenticated`.
- `envForSession(sessionId, workspace, observer)` records the observer for the session. When the endpoint receives `POST /api/v1/sites/{siteId}/deployments` from a known session, it calls `observer.onSiteDeploymentRequested()` before it asks for identity and forwards the request, whatever the result. `create-app.ts` records the `site_deploy` session feature from it (`docs/design/v2/model/session-features-header.md`). Subagents share the parent session's token, so their deployments count for the parent session.

## Lifetime

- One endpoint per agent process, shared by its sessions. A session's token is stable for the life of the endpoint; each `envForSession` call records the latest workspace for that session.
- On POSIX the socket lives in a fresh `mkdtemp` directory, private to the user (mode 0700).
- `close()` invalidates all tokens, closes open connections, stops listening and removes the socket directory; it can be called more than once.

## Known limits

- Workflow and script child runtimes that build their own execution adapters do not get the env.
- With an HTTP proxy configured, deployment packages are buffered in memory before upload.

## Tests

- `packages/bootstrap/tests/official-command-endpoint/endpoint.test.ts`: per-session tokens and private socket dir; each token asks for identity with its own session's workspace; the port builds `workspaceKey` from identity or path and logs `auth_request_failed` when the host rejects; rejected tokens and paths never reach the host; header replacement and streamed 3 MB upload; 401/2007 mapping; unreachable upstream; close removes the socket; the observer is called for every deployment request of the token's session and for no other call; `withOfficialCommandEnv` merge, `base: "empty"` and failure behavior; the auth-headers port request shape.
- `packages/bootstrap/tests/session-features-site-deploy.test.ts`: with a real endpoint and a fake forge-server, a deployment request adds `site_deploy` to the next model request even when forge-server rejects it.
- `packages/bootstrap/tests/official-command-endpoint/contract.test.ts`: module manifest and public entrypoint.
- `packages/forge-site-plugin/test/forge-site.test.mjs`: the CLI reads only the two env keys, sends only the session token, maps the `network` error header, and talks HTTP over the socket.
