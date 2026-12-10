# Spark official plugin command auth spec

> Status: current implementation facts (2026-10-21)
>
> Where command-line tools inside official plugins (currently only Spark Sites' `zcode-site`) get their identity when calling the Spark API.
> For the Agent-side endpoint's behavior and environment variables see `apps/spark-cli/docs/design/v2/official-command-endpoint.md`;
> for official MCP auth see [zcode-official-server-mcp-auth-spec.md](zcode-official-server-mcp-auth-spec.md);
> the two share the Host's credential resolution.

## 1. Identity and responsibilities

- A plugin command runs in the user session's Bash, and any process in that session can read its environment variables, so it
  **holds no credentials**: neither the Spark JWT nor the MaaS JWT enters the command process's env, arguments, or files.
- The Agent starts a local endpoint and the command sends requests to it; the endpoint only allows the plugin's API prefix (for Sites,
  `/api/v1/sites/*`), fetching fresh identity headers from the Host per request, adding `X-ZCode-App-Version`, and forwarding to the Spark API.
- The Host remains the sole credential authority, issuing them via the existing reverse request `interaction/requestOfficialMcpAuthHeaders`:

```text
zcode-site ──session token──▶ Agent endpoint ──requestOfficialMcpAuthHeaders(consumer=plugin-command)──▶ Host
     ▲                            │                                                                  │
     └──────── response streams back verbatim ◀──── add identity headers, forward to Spark API ◀──────────────── identity headers (used only for this forward)
```

## 2. Protocol

`interaction/requestOfficialMcpAuthHeaders`'s request params gain an optional `consumer`:

| consumer            | mcpKey   | Credential resolution                                                     |
| ------------------- | -------- | ------------------------------------------------------------------------- |
| omitted / `mcp-server` | required | Existing rule: when the selected Coding Plan has no valid plan, return `official_auth_plan_required` |
| `plugin-command`    | must not carry | Plan optional: see section 3                                              |

- The schema stays strict; `plugin-command` carrying `mcpKey`, or `mcp-server` missing `mcpKey`, are both rejected as parameter errors without triggering credential resolution.
- Old Agents do not send `consumer`; behavior unchanged.
- The Host's trust check only looks at `targetOrigin`; `pluginId` / `mcpKey` are used only for logging.
- First-issuance logging follows the official MCP format, additionally recording `consumer`.

## 3. Plan-optional resolution

Sites' free tier does not require a Coding Plan; the command only needs a login identity. With a plan it still carries the MaaS JWT, and the server determines the tier from it.

- When the selected Coding Plan has no valid plan (expired, wrong type), `plugin-command` falls back to a result carrying only the Spark JWT.
- Before falling back, re-read the identity snapshot; if identity changed during resolution, run another round rather than stitching two identity generations.
- Not logged in, MaaS JWT missing, or login family mismatching the selected plan still returns `official_auth_unavailable`.
- The two modes merge in-flight requests separately and never reuse each other's results.

## 4. Acceptance invariants

| ID          | Scenario                             | Assertion                                                                         |
| ----------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| OPC-AUTH-1  | Valid Coding Plan present            | Command requests carry both Spark JWT and MaaS JWT                                |
| OPC-AUTH-2  | Logged in, plan invalid or none selected | Only Spark JWT; `mcp-server` still returns `official_auth_plan_required`          |
| OPC-AUTH-3  | Not logged in / family mismatch / MaaS JWT missing | `official_auth_unavailable`; the endpoint returns a 401 with no body (error header `unauthenticated`) |
| OPC-AUTH-4  | Identity rotation during resolution  | Never emit an identity stitched from two generations                              |
| OPC-PROTO-1 | Illegal consumer and mcpKey combination | Parameter error; credential resolution not triggered                              |

Corresponding tests: `packages/shared/test/officialMcpAuthProtocol.test.ts`,
`packages/services/test/officialMcpCredentials.test.ts`、`packages/services/test/officialMcpAuthRemoteRouting.test.ts`。
