# Spark Official Server MCP Auth and Quota Status Spec

> Status: current implementation facts (2026-08-22)
>
> This doc is the current facts entry for the official Server MCP client auth, HTTP/stdio delivery and quota status.
> Historical phase designs are kept in the phase-1 / phase-2 docs as a Decision Log only, and are no longer an implementation basis.
>
> Official plugin commands (`consumer: "plugin-command"`) reuse the same reverse request; rules see
> [zcode-official-plugin-command-auth-spec.md](zcode-official-plugin-command-auth-spec.md)。

## 1. Identity and Responsibility

- Host/service is the user credential authority; the Renderer, relay and desktop main do not hold credentials.
- The Agent requests this round's identity headers from the Host through `interaction/requestOfficialMcpAuthHeaders`.
- The settings page uses a separate `mcp-status` CLI. The Host registers the actual target workspace before every `mcp/list` send,
  including compatibility retries and retries after a process rebuild; the management process cwd does not represent the request workspace.
- Only a legitimate `mcp-server` identity header request of the `mcp-status` lane (synonymous when consumer is omitted) may be routed by that client's
  registered workspace, without requiring it to become the chat owner of that workspace. Registration is only established by the Host's outbound entry,
  and a reverse request must not register itself; the attribution validation of chat requests, notifications and the old runtime is unchanged.
- Control-plane authorization still validates parameters, the exact workspace identity and the trusted Origin first, then reads the credential. Unregistered identities, illegal parameters
  and other consumers must not borrow this exception; when the process exits, the registration is cleaned up with the client and is not written into the chat owner table.
- HTTP MCP validates the origin per request in the adapter fetch wrapper; `server/discover`, `initialize`, notifications,
  `ping`, `tools/list`, the GET probe and `tools/call` all resolve and inject the current identity headers from the Host. When resolution fails it still sends an
  anonymous request, and the server authoritatively judges by request method; user entitlement should not decide tool catalog visibility.
- stdio MCP obtains the current identity payload of `server/discover`, `initialize`, notification, `ping`, `tools/list` and `tools/call`
  in `_meta["com.zcode/official-mcp-auth"]`; credentials must not enter the process env.
- `Authorization` carries the Spark JWT; `X-Bigmodel-Authorization` carries the current family's MaaS JWT.
- `X-Coding-Plan-Api-Key` belongs only to the server-side legacy compatibility channel; the client must not send it or allow a plugin to inject it statically.

## 2. Product Scope and Wire Scope

Plan attribution and the actual request headers are two sets of semantics; deriving the product connection type from wire fields is forbidden:

| Connection | planScope (quota attribution) | wireScope (identity headers) |
| ----------------------- | ------------------------------- | ------------------------------- |
| ZAI / BigModel Personal | `PERSONAL`                      | `PERSONAL`                      |
| BigModel Team           | `TEAM + organization + project` | `TEAM + organization + project` |
| ZAI Team                | `TEAM + organization + project` | `null`                          |

ZAI Team wire behavior matches Off-Peak: it does not send `Bigmodel-Target-Type`,
`Bigmodel-Organization` or `Bigmodel-Project`, and the server-side fallback recognizes it; but the local quota attribution must stay TEAM,
otherwise the entitlement Team request scope would be misjudged as Personal and `/api/v1/mcp/usage` would be skipped.

An old or malformed Team key missing organization/project must not fall back to Personal. Tool calls may keep the existing fallback,
but they do not produce a precisely attributable quota scope.

## 3. Quota and Banner

- The HTTP official MCP server validates the Spark identity and Coding Plan when a request enters the route; the client carries usable identity headers uniformly for connection, discovery and
  call requests. When logged in but without a Coding Plan, it carries only the Spark JWT and no MaaS JWT,
  and the server returns a protocol-level error code; quota failure at the tool-call layer still returns a structured result with `isError=true`.
- If the HTTP adapter cannot resolve identity headers before any request is sent, it hands a request without identity headers to the server for authoritative judgment;
  it must not promote `official_auth_unavailable` / `official_auth_plan_required` to a connection failure.
- `/api/v1/mcp/usage` is an optional data plane of entitlement; a failure only clears `mcpQuota`.
- The server-side `total_usage` maps to one `MCP_USAGE_LIMIT`; the percentage keeps the "used share" convention.
- The quota scope matches exactly by family, Personal/Team and organization/project.
- The structured `quota_exceeded` / `coding_plan_required` of HTTP official MCP can be projected as a Composer banner;
  stdio results are produced by the plugin process and are not trusted UI facts.
- A banner dismissal is saved in the current renderer memory by `(sessionId, dismissKey)`, at most 256 entries;
  it is not written to localStorage, Host, snapshot or relay, and the hint may appear again after an app restart.
- A new successful call of the same `(serverName, toolName)` overrides the old failure; a new failure rowId forms a new hint instance.

## 4. Remote and Audit

- The workspace identity uses `workspaceIdentity?.trim() || workspacePath`; workspacePath is used only for execution/display.
- The Host logs one info for the first identity-header grant of each `(pluginId, mcpKey, workspaceKey)`; later ones go to debug.
- When an authorization callback is rejected at the workspace routing stage, the Host records the lane, failure stage, protocol error code and request correlation id,
  not the raw request or credentials; a successful grant log carries the lane, to distinguish chat from settings probes.
- A successful credential resolution must record the MaaS JWT remaining validity at info level (seconds only, never the token): the MaaS JWT has no refresh
  chain, and after expiry the server collapses the upstream 401 into `coding plan is required`, so that number is the only self-provable
  distinguishing clue on the client; production builds do not persist debug, so it must be info. Resolution is the same order of magnitude as official MCP requests, and must be deduplicated by the key
  `(providerFamily, planTargetType, validity-hour bucket | expired | unparsable)`: the same key
  is not recorded twice; a token change, PERSONAL/TEAM switch or bucket crossing (including across midnight) always produces a new key.
- The audit set must be bounded; different SSH/WSL/Docker identities on the same path must not suppress each other.
- Host validation only guarantees the credential flows to the current Spark API origin; stdio identity headers entering the plugin process is a known boundary.

## 5. Acceptance Invariants

- When not logged in or the login state is incomplete, the HTTP MCP control plane still requests with the existing anonymous degradation semantics; when logged in but without a Coding Plan,
  it must send the Spark JWT and must not send the MaaS JWT, so the server can distinguish `1006` from `3101`.
- Every HTTP request and every official stdio outbound protocol message re-resolves the identity; logging in, upgrading or logging out after connecting takes effect on the next request
  without reconnecting.
- Anonymous or non-entitled calls must not reach the gateway/upstream, do not check or deduct quota, and do not write usage.
- An untrusted Origin still fails before any network request and credential read, and is not in the anonymous degradation scope.
- ZAI Team quota is visible, but the wire headers stay the same as Off-Peak.
- Quotas do not cross Personal/Team/family/project.
- After dismissing a banner, switching session/pane and coming back still hides it; a new failure shows it again.
- The final 401 saves the server request id and releases the response body.
- The delivery semantics of Desktop continuous and Web remote replayable are unchanged.

Core cases:

| ID | Scenario | Assertion |
| ------------- | ---------------------- | --------------------------------------------------------------------- |
| OMCP-CALL-001 | Has a valid Coding Plan | Connection, discovery, GET probe and `tools/call` all inject the latest identity and succeed |
| OMCP-CALL-002 | Not logged in or no auth port | Requests with anonymous degradation; when the server returns an unauthenticated error, record the corresponding request id |
| OMCP-CALL-003 | Logged in but no Coding Plan | The connection request carries the Spark JWT and no MaaS JWT; the server error can distinguish login state from plan state |
| OMCP-CALL-004 | Log in or upgrade after connecting | No reconnect; the next call re-resolves the identity and succeeds |
| OMCP-STDIO-01 | Official stdio logged in | The `_meta` of initialize, tools/list and tools/call all carry the current identity payload |

Settings probe regression (OMCP-SETTINGS, candidate E2E, not auto-promoted): with or without a chat runtime,
the current identity can be obtained; A→B→A and overlapping requests keep the target attribution and late results do not overwrite the current page; unregistered workspaces,
different identities on the same path, illegal parameters, other consumers and old chat clients are still rejected; after the probe process is rebuilt it
registers again; after logout, a refresh does not reuse the old credential; phone `/remote` uses the same Host, and credentials do not enter the phone or relay.
