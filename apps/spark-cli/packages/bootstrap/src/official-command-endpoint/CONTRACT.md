# cli-official-command-endpoint

An official plugin command (currently only forge-site) needs to call forge-server, but cannot hold the user credentials (Spark Sites technical plan 5.8). The agent process starts a local HTTP endpoint (a UDS under a private directory on POSIX, a named pipe on Windows), and injects the address and each session's random token into that session's command process through `SPARK_OFFICIAL_ENDPOINT` / `SPARK_OFFICIAL_ENDPOINT_TOKEN`.

```text
CLI ──token──▶ endpoint ──recognizes the session, lets through only /api/v1/sites/*──▶ host fetches the identity header on demand (consumer=plugin-command)
                 └──▶ adds the identity header and X-Forge-App-Version, streams the forward to forge-server ──▶ the response streams back as is
```

Invariants:

- The environment wrapper must keep all capabilities of the underlying execution port, including adb path resolution (which does not trigger environment injection), the Bash background lifecycle outside the ExecutionPort interface, and the background wait; an explicit background and a timeout-to-background both inject the same session environment, and a capability the underlying layer does not support is not exposed. Execution options, return values and errors are passed through as is, and the background state is managed only by the original executor.
- The identity header appears only in the memory of this forward, and is not cached, not written to disk, not put into env, not logged; credential headers brought by the client are always discarded.
- A token is only recognized if issued by this endpoint, stable per session; after `close` all are invalidated. Even if a token leaks, it can only call the allowed interfaces while the agent is alive, and cannot get the JWT.
- The endpoint's own failures use 2007 plus `X-Forge-Official-Endpoint-Error`; with no identity it returns a 401 with no response body, consistent with forge-server.
- On receiving `POST /api/v1/sites/{siteId}/deployments`, the endpoint first calls back that session's observer, then gets the identity and forwards, without looking at the result; create-app uses this to tag `site_deploy` (docs/design/v2/model/session-features-header.md).

Intersection with other modules: the trusted validation of the identity header and the credential resolution are in the host (`sparkAgentService` and `officialMcpCredentials`), and this module only calls `interaction/requestOfficialMcpAuthHeaders`.
