# Exa MCP OAuth re-authentication root cause analysis

> Analysis date: 2026-08-13
> Analysis baseline: `exa-oauth-analysis` / `bfc91c54a9507beae4820c58f86a25fc3c44104d`
> Scope: analysis only, no production code changes, no OAuth authorization or token requests executed
> MCP server: `plugin:exa:exa`

## 1. Conclusions summary

### Problem 1: why re-authentication is required after some time

The confirmed direct mechanism is:

1. Spark's current implementation persists and loads the refresh token; after a successful refresh it also atomically updates the client/token pair. No code bug of the form "a refresh token saved normally is always lost on restart" was found in the current implementation.
2. When the MCP returns unauthorized, the MCP SDK prefers the saved refresh token. If Exa returns `invalid_grant`, the SDK deletes the token, keeps the client, then retries and enters browser authorization.
3. This machine's runtime state is exactly "only client/discovery left, no token/canonical pair", so the current state necessarily enters re-authorization instead of continuing to refresh.
4. The 2026-08-12 logs show Exa still connectable at `08:54:49Z` and already in interactive authorization at `09:00:13Z`, consistent with the timeline "after the access token expired, refresh did not recover and the token was invalidated".

However, existing logs do not record the Exa token endpoint's response status or OAuth error code, so current evidence alone cannot uniquely determine the upstream cause of the refresh failure:

- Exa actively expired/revoked the refresh token;
- a historical old version or concurrent authorization once produced a mismatched client/token pair;
- other Exa server-side policy or transient error.

The current credential implementation already handles interleaved client/token overwrites with the canonical pair, cross-process file locking and compare-and-delete. So "desktop and CLI current code still plainly overwrite each other's tokens" is not a confirmable root cause this time; legacy-key writes by un-upgraded old processes remain a compatibility-window risk.

**Assessment:**

- Re-authorization after refresh failure: OAuth's normal degradation behavior.
- Token endpoint error codes not recorded, making token expiry, revocation, client mismatch and server error indistinguishable: **observability design defect**.
- Token missing in the current state: **confirmed fact**; the specific deletion cause is affected by the 2026-08-11 manual reset and cannot all be attributed to the program.
- Multiple independent runtimes can concurrently start OAuth/DCR for the same MCP: **architecture design defect**, which amplifies credential rotation and re-authentication instability.

### Problem 2: why the second authorization timed out

The direct root cause is confirmed:

- The Session startup path hardcodes the human OAuth wait ceiling at **15 seconds**.
- That value overrides the `oauth.ts` default of **5 minutes**.
- After 15 seconds, the connection is marked `MCP server plugin:exa:exa OAuth authorization timed out`, the local callback server is closed, and the current state's PKCE verifier is cleaned up.
- A user logging in via browser, choosing a team, reading the page and clicking Authorize usually cannot reliably finish within 15 seconds.

The settings page's own background connection usually does not pass 15 seconds and uses 5 minutes; but the settings page lease and the Session lease create different connections under session isolation by default, so they have different `mcpConnectionId`, callback ports, state and browser URLs. The settings page's 5-minute wait cannot extend or take over the Session's 15-second OAuth.

**Assessment:**

- Session limiting human browser authorization to 15 seconds: **implementation bug / product behavior bug**.
- The settings page and Session creating multiple independent authorization transactions for the same OAuth identity, with no cross-lease/process single-flight: **architecture design defect**.
- The timeout cleanup of the callback listener and PKCE state is itself basically correct and not the stale-state root cause.

### Exa `Server Components render` error

The strongest Spark-side inducements are:

1. DCR registration writes that attempt's random localhost port into `redirect_uris`.
2. Later OAuth sessions listen on another random port each time.
3. Spark prefers reusing the persisted old `client_id`.
4. After a refresh failure, the second authorization may therefore send "old `client_id` + new `redirect_uri`".

This machine's current client registered redirect URI port is `54735`; the failed authorizations on 2026-08-13 used new ports like `58670` and `58676`. If Exa does exact matching on DCR redirect URIs, this triggers a redirect validation failure; when the Exa Next.js authorization page does not turn it into a proper OAuth error page, it may appear as a generic Server Components production error.

This is a **high-confidence inference, not a directly captured Exa server-side stack**. RFC 8252 allows loopback native clients to use any port at authorization time, and a compliant server may ignore port differences; without a logged-in network trace this time, we cannot confirm whether Exa implements that exception. In anonymous read-only probes, both redirects first `307` to the login entry, showing Exa defers final validation until after login, so the anonymous stage could neither prove nor rule out a mismatch.

Also, multiple connections concurrently producing multiple client/state/authorization URLs can make the user click an already-timed-out URL or a non-target connection's URL; this is a confirmed amplifying factor. The Exa page itself substituting a generic SSR error for a structured OAuth error is also a robustness problem on their side.

## 2. Fact boundaries and evidence levels

This document uses the following markers:

- **Confirmed**: directly provable from code, logs or this machine's persisted state.
- **Strongly consistent inference**: implementation behavior matches the on-site shape, but token endpoint or Exa server logs are missing.
- **Candidate inducement**: holds at the protocol level, but current evidence cannot rank it as the unique root cause.

Key evidence not obtained:

- Exa `/api/oauth/token`'s HTTP status, `error` and `error_description` for the failed refresh.
- Browser Network trace and Next.js digest of `dashboard.exa.ai` / `auth.exa.ai` under login state.
- Exa server-side client registry, redirect validation and Server Components stack.

Therefore this document does not write `invalid_grant`, `invalid_redirect_uri` or Exa deleting the DCR client as directly observed facts.

## 3. Actual plugin configuration and OAuth discovery

### 3.1 The plugin configuration actually loaded

The actual official plugin manifest:

`~/.spark/cli/plugins/cache/claude-plugins-official/exa/3.4.0/.claude-plugin/plugin.json:10-17`

```json
{
  "exa": {
    "type": "http",
    "url": "https://mcp.exa.ai/mcp?client=claude-code-plugin",
    "headers": {
      "x-exa-source": "claude-code-plugin"
    }
  }
}
```

The plugin root also has `mcp.json:3-9`, whose URL parameter is `client=agent-plugin`. But the current loader looks for `.mcp.json` (with a leading dot) by default, and that directory has no `.mcp.json`; the actual definition comes from the manifest. If `.mcp.json` existed, the loader would use `{ ...fromFile, ...fromManifest }`, with the manifest overriding same-named entries, see:

- `apps/spark-cli/packages/adapters/src/plugins/mcp.ts:17-24`
- `apps/spark-cli/packages/adapters/src/plugins/mcp.ts:34-42`

So the current actual configuration and credential prefix correspond to the `claude-code-plugin` URL, and the root `mcp.json` does not enter this loading path.

The manifest has no explicit OAuth configuration. For an HTTP/SSE MCP without an Authorization header, Spark automatically enables authorization_code discovery:

- `apps/spark-cli/packages/adapters/src/mcp/index.ts:1012-1025`

### 3.2 The 2026-08-13 on-site discovery

Credential-free read-only requests to the MCP endpoint:

```text
HTTP 401
WWW-Authenticate:
  Bearer resource_metadata="https://mcp.exa.ai/.well-known/oauth-protected-resource/mcp"
```

resource metadata:

```text
resource              https://mcp.exa.ai/mcp
authorization_server  https://auth.exa.ai
scope                 mcp:tools
```

authorization server metadata:

```text
authorization_endpoint              https://auth.exa.ai/oauth/authorize
token_endpoint                      https://auth.exa.ai/api/oauth/token
registration_endpoint               https://auth.exa.ai/api/oauth/register
grant_types_supported               authorization_code, refresh_token
code_challenge_methods_supported    S256
token_endpoint_auth_methods         none
```

Exa explicitly declares support for refresh tokens and public clients. Its scope list has no `offline_access`, but that alone does not prove it does not issue refresh tokens; the MCP SDK only appends that scope automatically when the server declares `offline_access`.

## 4. First authorization timeline

The following timeline combines code and the real 2026-08-11 logs. Three OAuth connections appeared that day; two failed at about 15 seconds, the other succeeded after about 74 seconds.

```text
user/browser       settings lease         Session lease A/B        OAuth Provider       Exa Auth        creds file
    |                  |                       |                       |                 |              |
    |                  | connect              | connect               |                 |              |
    |                  +---------------------->|                       |                 |              |
    |                  |                       +---------------------->|                 |              |
    |                  |                       |   each connection builds its own callback server      |              |
    |                  |                       |   ports 54723 / 54726 / 54735                        |              |
    |                  |                       |<----------------------|                 |              |
    |                  |                       |                       | discovery       |              |
    |                  |                       |                       +---------------->|              |
    |                  |                       |                       | DCR: redirect_uri=current port |
    |                  |                       |                       +---------------->|              |
    |                  |                       |                       |<-- client_id ----|              |
    |                  |                       |                       | save client_information         |
    |                  |                       |                       +------------------------------->|
    |<-----------------+-----------------------+--- show one or more authorization URL --|              |
    |                  |                       |                       |                 |              |
    |                  |                       |-- 15s timeout --------X                 |              |
    |                  |                       | close callback + clear current state verifier         |              |
    |                  |                       | failed / tools=0                        |              |
    |                  |                       |                       |                 |              |
    | log in / pick team / click Authorize (~74s) |                       |                 |              |
    +---------------------------------------------------------------->|<-- callback code-|              |
    |                  |                       |                       | code exchange    |              |
    |                  |                       |                       +---------------->|              |
    |                  |                       |                       |<-- access/refresh tokens -------|
    |                  |                       |                       | saveMany(canonical, client, tokens)
    |                  |                       |                       +------------------------------->|
    |                  | connected / 2 tools   |                       |                 |              |
```

Real logs (fields minimized, no URLs, codes or tokens included):

```text
~/.spark/cli/log/forge-2026-08-11.jsonl

3779  11:25:53.335Z authorization.required connection=9df9... callback=54723
3781  11:25:53.627Z authorization.required connection=06c8... callback=54726 session=yes
3785  11:25:54.502Z authorization.required connection=85a0... callback=54735
3819  11:26:08.351Z failed connection=9df9... OAuth authorization timed out
3824  11:26:08.631Z failed connection=06c8... OAuth authorization timed out
3936  11:27:08.338Z authorization.completed connection=85a0...
3948  11:27:11.248Z connected connection=85a0... tools=2
```

From `11:25:54.502Z` to `11:27:08.338Z` is about 73.8 seconds, directly proving a real human authorization can take much longer than 15 seconds while still under 5 minutes.

## 5. Problem 1: refresh token saving, loading and invalidation

### 5.1 The current implementation saves and loads the refresh token

The OAuth provider reads the client and tokens from the same credential pair:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:182-199`
- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:213-215`
- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:434-505`

After token exchange or refresh, `saveTokens` publishes:

- `authorization_credentials`: the canonical client/token pair;
- `client_information`: the legacy client mirror;
- `tokens`: the legacy token mirror;

in one `saveMany`:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:217-250`

`saveMany` updates multiple keys in one read-modify-write:

- `apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts:152-161`

The whole read-modify-write is protected by a cross-process file lock, then atomically written back:

- `apps/spark-cli/packages/adapters/src/auth/shared-credentials.ts:260-270`

The credential file's on-site permission is `0600`.

Conclusion: in the current implementation, the refresh token is not memory-only, nor is the whole file overwritten separately by desktop and CLI without locks.

### 5.2 client/token pairing protection

The current canonical v2 logic explicitly handles these concurrent cases:

- when a legacy token is deleted, the old token is not resurrected from canonical: `oauth.ts:439-447`
- the canonical pair is only reused when the legacy token matches the canonical token: `oauth.ts:448-460`
- when the client is unchanged, a new refresh result written by an old process can be accepted: `oauth.ts:461-467`
- when both client and token changed and cannot be proven to belong to the same transaction, the client is kept and the untrustworthy token dropped: `oauth.ts:468-476`
- invalidating an old snapshot uses compare-and-delete and does not delete a new pair another transaction just wrote: `oauth.ts:334-373`

Corresponding tests:

- PKCE state isolation of concurrent adapters: `mcp-oauth.e2e.test.ts:248-349`
- DCR clients bound to their own transactions: `mcp-oauth.e2e.test.ts:351-375`
- canonical pair atomic publish: `mcp-oauth.e2e.test.ts:482-512`
- mixed-version read/write: `mcp-oauth.e2e.test.ts:514-601`
- refusing to splice legacy client/token from different transactions: `mcp-oauth.e2e.test.ts:603-643`
- compare-and-delete: `mcp-oauth.e2e.test.ts:645-680`
- refresh uses the winning canonical pair: `mcp-oauth.e2e.test.ts:686-773`

So in the current version there is no static or test evidence for "client and refresh token are frequently overwritten into wrong combinations by concurrency". Historical old versions did have this risk, which is why the compatibility and canonical logic above exists; if un-upgraded processes run on the same machine, legacy writes can still make a new reader actively drop the token and require re-authorization because pairing cannot be proven.

### 5.3 SDK behavior after access token expiry

Repo pin:

`apps/spark-cli/packages/adapters/package.json:105`

```text
@modelcontextprotocol/client 2.0.0
```

Read-only check of the npm release `@modelcontextprotocol/client@2.0.0/dist/index.mjs`:

- `754-779`: when a refresh token exists, the token endpoint is called first, and `provider.saveTokens` is called on success.
- `780-790`: with no usable refresh, or after a fall-back-able refresh error, a new authorization URL and PKCE verifier are generated and interactive authorization begins.
- `610-624`:
  - `invalid_grant`: invalidate tokens and retry;
  - `invalid_client` / `unauthorized_client`: invalidate client and tokens and retry.

The Spark provider's invalidate implementation is at:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:296-305`
- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:334-373`

So the path after an access token expires is:

```text
MCP 401
  -> SDK tries refresh_token
     -> success: saveTokens, new access token persisted
     -> invalid_grant: delete token, keep client, go to browser authorization
     -> invalid_client: delete client + token, re-DCR/authorize
     -> some server_error: may fall back to browser authorization directly, not necessarily deleting the old client first
```

### 5.4 This machine's credential state

The authoritative credential file is:

```text
~/.spark/v2/credentials.json
mode: 0600
Exa credential prefix: mcp:oauth:c50fd1fa63fb88a233be0688
```

Currently only:

```text
discovery_state
client_information
```

Currently absent:

```text
tokens
authorization_credentials
code_verifier
```

The current client information is recorded only as a redacted summary:

```text
client_id SHA-256 first 12: d31ae07a373b
client_name: Spark plugin:exa:exa
client_secret: none
client_id_issued_at: 2026-08-11T11:25:54Z
grant_types: authorization_code, refresh_token
registered redirect URI:
  http://127.0.0.1:54735/oauth/callback/mcp/plugin%3Aexa%3Aexa
```

`credentials.json:27-28` also shows only the two Exa keys above; this document did not read or record any token plaintext.

The Exa keys in the historical manual backup/reset files likewise contain only client/discovery/verifier, no tokens, and the client changed several times:

```text
credentials.json.exa-backup-20260725-215609   client hash c27de9b37128
credentials.json.exa-backup-20260725-215921   client hash 1ed8dd1faa86
credentials.json.exa-backup-20260725-220036   client hash a040da9c8465
credentials.json.exa-reset-20260811-192515    client hash fa0c35e0d90f
credentials.json                              client hash d31ae07a373b
```

These filenames themselves show the state includes manual backup/reset. So:

- "no token currently" is a fact;
- "all tokens were abnormally deleted by the program" is not a provable conclusion;
- repeatedly producing new DCR clients is a fact, consistent with both concurrent authorization transactions and manual resets.

The user-specified `~/.spark/db` does not exist on this machine; the actual SQLite is at `~/.spark/cli/db/db.sqlite`. Its schema has no OAuth credential/MCP credential tables; the authoritative source of OAuth credentials remains `~/.spark/v2/credentials.json`.

### 5.5 Runtime timeline

```text
~/.spark/cli/log/forge-2026-08-12.jsonl

1816  08:54:49.770Z  Exa connected, tools=2
1899  09:00:13.958Z  Exa authorization.required, callback=61820
1909  09:00:28.969Z  OAuth authorization timed out
```

"Connected successfully first, then about 5 minutes later a new connection entered authorization" rules out "the first authorization was never saved / never took effect". It is consistent with the token later expiring or becoming un-refreshable.

### 5.6 Problem 1 root cause conclusions

| Layer | Conclusion | Evidence level | Assessment |
|---|---|---:|---|
| Direct trigger | No usable token now, the SDK can only re-authorize | Confirmed | State fact |
| refresh flow | When a refresh token exists it is loaded, refresh is tried, success is persisted | Confirmed | Implementation correct |
| After refresh failure | `invalid_grant` deletes the token; `invalid_client` deletes client+token | Confirmed | Reasonable degradation |
| This refresh's specific error | Not logged, cannot be uniquely determined | Confirmed gap | Observability design defect |
| Current multi-process overwrite | canonical pair + file lock protect normal writes | Confirmed | Not the current main root cause |
| Old process/legacy mixed writes | Actively drops the token when pairing cannot be proven | Confirmed code behavior | Compatibility risk |
| Concurrent OAuth/DCR | Different leases/processes can re-authorize and register clients | Confirmed | Architecture design defect |

## 6. Problem 2: the 15-second timeout chain and connection isolation

### 6.1 Where the 15 seconds comes in

Session runtime definition:

- `apps/spark-cli/packages/core/src/runtime/methods/mcp.ts:5`

```ts
const MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS = 15_000;
```

Passed in at Session startup:

- `apps/spark-cli/packages/core/src/runtime/methods/mcp.ts:37-46`

```ts
connectConfiguredServers(servers, {
  oauthAuthorizationTimeoutMs: MCP_SESSION_OAUTH_AUTHORIZATION_TIMEOUT_MS,
  // ...
})
```

The adapter passes it to the OAuth session:

- `apps/spark-cli/packages/adapters/src/mcp/index.ts:680-719`
- `apps/spark-cli/packages/adapters/src/mcp/index.ts:770-787`

```ts
authorizationTimeoutMs:
  oauthAuthorizationTimeoutMs ?? this.mcpOAuth?.authorizationTimeoutMs
```

The actual wait for the callback uses `oauthSession.timeoutMs`:

- `apps/spark-cli/packages/adapters/src/mcp/index.ts:570-600`

```ts
withTimeout(
  oauthSession.waitForAuthorizationCallback(),
  oauthSession.timeoutMs,
  `MCP server ${name} OAuth authorization timed out`,
)
```

The OAuth module's 5-minute default only applies when the caller does not override it:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:20`
- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:96-107`

```ts
timeoutMs:
  input.options?.authorizationTimeoutMs
  ?? DEFAULT_MCP_OAUTH_CALLBACK_TIMEOUT_MS
```

So a second authorization triggered by Session startup definitely hits 15 seconds, not 5 minutes.

### 6.2 Why the settings page cannot save the Session

The settings page `mcp/list` background connection does not pass `oauthAuthorizationTimeoutMs`:

- `apps/spark-cli/packages/bootstrap/src/forge-protocol/mcp.ts:81-105`

That connection usually uses the 5-minute default. The logs contain session-less connections that timed out only after about `300xxx ms`, for example:

```text
~/.spark/cli/log/forge-2026-08-11.jsonl:1920
durationMs=300864
error=MCP server plugin:exa:exa OAuth authorization timed out
```

But the protocol entrypoint issues different leases to the settings page and Session:

- settings page: `protocol-settings`
- Session: `appOptions.sessionId`

See:

- `apps/spark-cli/packages/bootstrap/src/forge-protocol-entrypoint.ts:101-115`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-entrypoint.ts:126-133`

The connection pool's default isolation is `session`, and the connection key uses `leaseId` for non-workspace-isolated servers:

- `apps/spark-cli/packages/adapters/src/mcp/pool.ts:296-308`
- `apps/spark-cli/packages/adapters/src/mcp/pool.ts:317-328`

Therefore:

```text
protocol-settings lease
  -> connection A
  -> callback port A
  -> state A
  -> default 5 minutes

session lease
  -> connection B
  -> callback port B
  -> state B
  -> 15 seconds
```

The pending connection reuse at `index.ts:153-168` only holds within the same adapter/record and cannot be shared across pool entries.

### 6.3 2026-08-13 concurrent runtime evidence

```text
~/.spark/cli/log/forge-2026-08-13.jsonl

6657  08:25:15.711Z required
      connection=461a95... session=yes callback=58676 state=17f0...
6658  08:25:15.747Z required
      connection=fb8aa7... session=no  callback=58670 state=7c51...

6680  08:25:30.722Z connection=461a95... timed out
6683  08:25:30.754Z connection=fb8aa7... timed out
```

Two connections built different callback ports and state for the same Exa server at the same moment, each failing about 15 seconds later. It directly proves the current runtime has no global OAuth single-flight.

### 6.4 Second authorization failure timeline

```text
Session/settings     OAuth Provider        creds file          MCP SDK          Exa Auth/Page       browser
     |                    |                   |                 |                    |               |
     | connect            |                   |                 |                    |               |
     +------------------->| load client/tokens|                 |                    |               |
     |                    +------------------>|                 |                    |               |
     |                    |<-- old client; token may or may not exist |                    |               |
     |                    |                   |                 | MCP 401 / refresh |
     |                    +------------------------------------>|------------------->|
     |                    |                   |                 |                    |
     |                    |                   |      refresh failed/unavailable     |
     |                    |<------------------------------------|                    |
     |                    | invalidate token (exact error not logged)|                    |
     |                    +------------------>| delete token    |                    |
     |                    |                   |                 |                    |
     |                    | new random callback port + new state   |                    |
     |                    | reuses old client_id                 |                    |
     |                    +------------------------------------>| authorize request  |
     |                    |                                     | old client_id      |
     |                    |                                     | new redirect_uri   |
     |                    |                                     +------------------->|
     |                    |                                     |                    | Authorize page
     |                    |                                     |                    | possible SSR error
     |                    |                                     |                    |
     |<-- authorization URL/status -----------------------------+                    |
     |                                                                 15s timer      |
     |--------------------------- 15s --------------------------------X               |
     |                    | close callback server                                  |
     |                    | clear current state verifier                           |
     |<-- failed/tools=0  |                                                         |
     |                                                                 user clicks later  |
     |                                                                 callback to old port
     |                                                                 -> closed/failed |
```

If it is a settings-page standalone connection, the last timing point is usually 5 minutes; it can still exist in parallel with the Session's 15-second transaction.

### 6.5 Does a stale state remain after timeout

callback server:

- listens on a random `127.0.0.1:0` port: `apps/spark-cli/packages/adapters/src/auth/localhost-callback.ts:69-83`
- strictly checks path, state and code: `localhost-callback.ts:32-59`
- `close()` closes the HTTP server: `localhost-callback.ts:83-90`

OAuth session:

- `close()` closes the callback server first, then the provider: `oauth.ts:96-100`
- provider `close()` cleans the current state's verifier: `oauth.ts:312-331`
- the verifier key contains the full state: `oauth.ts:538-545`

No Exa `code_verifier` exists in the current credentials, consistent with successful cleanup. `discovery_state` is kept; it is reusable discovery metadata, not callback stale state.

What really remains is:

- authorization URLs still open in the browser whose callback port is already closed;
- DCR clients registered on the Exa side but no longer used;
- users facing multiple URLs cannot tell which is still valid.

Therefore:

- local callback listener not cleaned up: **no, not found**.
- PKCE verifier wrongly deleted/left across states: **neither the current implementation nor the on-site evidence supports that**.
- stale browser URL / stale DCR client: **a design-level production path exists**.

## 7. Evidence chain for the Exa Server Components error

### 7.1 Old client and new redirect URI

Each OAuth session creates new state and a random port:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:67-80`
- `apps/spark-cli/packages/adapters/src/auth/localhost-callback.ts:69-83`

DCR metadata uses that attempt's full callback URL:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:163-175`

Later it prefers reading and reusing the stored client:

- `apps/spark-cli/packages/adapters/src/mcp/oauth.ts:182-199`

The MCP SDK constructs the authorization request using:

- `clientInformation`: the old client;
- `provider.redirectUrl`: the current new random port.

See the npm package:

- `@modelcontextprotocol/client@2.0.0/dist/index.mjs:698-730`
- `@modelcontextprotocol/client@2.0.0/dist/index.mjs:780-790`

Local comparison:

```text
registered redirect port: 54735
later log port examples: 61820, 58670, 58676
```

This proves Spark does build the "persisted client + new callback port" combination.

### 7.2 Why it can only be a high-confidence inference

Read-only probes against the current redacted client, without login state or authorization clicks:

```text
registered redirect  -> HTTP 307 -> auth.exa.ai /?callbackUrl=...
mismatched redirect  -> HTTP 307 -> auth.exa.ai /?callbackUrl=...
```

Both requests enter the login page first; the anonymous responses exposed neither the final redirect validation result nor a Server Components error. Therefore:

- cannot claim `invalid_redirect_uri` has been captured;
- cannot rule out Exa correctly allowing loopback port variation per RFC 8252;
- the generic SSR error on the logged-in page still needs a Network trace or Exa logs to confirm.

The page still shows `Authorize Forge plugin:exa:exa`, meaning it at least obtained the client display info; this lowers the probability of "client_id completely nonexistent", but cannot rule out an incomplete client state, abnormal team binding or abnormal authorization records.

### 7.3 Other candidate inducements

Ranked by current evidence:

1. **Redirect validation / page handling abnormal for old DCR client + new callback port**
   The Spark combination is confirmed; whether Exa rejects it is not.
2. **Concurrent authorization URLs / already-timed-out URLs**
   Multiple connections, states and ports confirmed by logs. The user may log in or click on the wrong transaction.
3. **Exa Personal team / account server-side data anomaly**
   Compatible with the page's Server Components error, but Spark has no evidence to verify.
4. **Duplicate DCR itself conflicting**
   Spark producing multiple clients is confirmed; but DCR usually allows registering multiple clients, and there is no evidence of Exa returning a conflict.

### 7.4 Assessment

- Spark long-term reuses a DCR client bound to one attempt's callback URI while using a random callback port each time: **implementation/design boundary defect**. Even if Exa supports the loopback port exception, unverified server-side leniency should not be relied on.
- Spark lacks single-flight for the same OAuth identity, producing multiple URLs and DCR clients: **architecture design defect**.
- The Exa page shows OAuth parameter/account data problems as a generic Server Components production error: **Exa page robustness bug**.

## 8. Test coverage and gaps

Existing test coverage:

- pending OAuth reuse within one adapter, bounded caller timeout not closing the shared connection: `mcp.test.ts:880-932`
- per-connect OAuth timeout effective: `mcp.test.ts:994-1032`
- two-adapter concurrent PKCE isolation: `mcp-oauth.e2e.test.ts:248-349`
- DCR client transaction binding, canonical pair, mixed-version, refresh: see section 5.2.

Key gaps:

1. No test for "DCR client's registered port differs from the new callback port after session rebuild".
2. No strict simulation of the authorization server doing exact `redirect_uri` matching or the RFC 8252 loopback port exception.
3. No coverage of `protocol-settings lease + session lease` authorizing the same server in parallel.
4. No test of the full Spark state, logs and second authorization URL after refresh returns `invalid_grant`.
5. No product behavior test for human authorization taking longer than 15 seconds.
6. No assertion that token endpoint errors are recorded redacted as diagnosable events.

## 9. Fix suggestions (suggestions only, not implemented)

### P0: fix the 15-second human authorization timeout

Do not equate Session startup's blocking budget with the OAuth transaction lifecycle:

```text
Session startup budget 15s
  -> only decides "whether this Session keeps waiting"
  -> does not close the global/settings-page OAuth transaction

OAuth transaction lifecycle
  -> independent 5 minutes or user cancel
  -> state continuously shown on the settings page
  -> later Sessions automatically reuse the credentials on success
```

If the lifecycle cannot be split yet, at least do not hard-close an OAuth transaction that has already entered browser interaction at 15 seconds.

### P0: add single-flight for the same OAuth identity

The coordination key should be based on OAuth credential identity, not connection lease:

```text
serverName + serverUrl + clientId + scope + redirectPath
```

Only one leader is allowed to:

- run discovery/DCR;
- hold the callback server/state/verifier;
- expose the unique authorization URL;
- publish the client/token pair.

Other settings/session connections only subscribe to the transaction result; their own 15-second startup waiter timeouts must not cancel the leader.

Across Node processes a file lock/lease or management in a shared host is needed; `record.connecting` within one adapter is not enough.

### P0: stabilize the DCR / callback URI relationship

Evaluate in priority order:

1. Use a stable callback broker / deep link, forwarded by Spark to the current transaction;
2. If staying on loopback, register a native redirect without a fixed port and confirm Exa supports any port per RFC 8252;
3. If Exa only accepts exact URIs, when the current callback URI is not in the client's registered set, invalidate the old client and re-DCR instead of reusing it;
4. Include redirect compatibility in the discovery/DCR capability cache and tests.

### P1: add redacted OAuth diagnostic events

Record these, but never record tokens, codes or client secrets:

```text
event=mcp.oauth.refresh.failed
mcpServerName
oauthErrorCode=invalid_grant | invalid_client | server_error | transport_error
httpStatus
clientIdHash
credentialPairVersion
credentialSource=canonical | legacy
willInvalidate=client | tokens | none
willStartInteractive=true/false
```

Also record on authorize page failure:

```text
clientIdHash
registeredRedirectOrigin/path/portHash
currentRedirectOrigin/path/portHash
stateIdHash
connectionId
leaseId/isolation
```

### P1: improve stale URL UX

- After an authorization URL times out, the settings page should clearly show "this link has expired, please generate a new link".
- When multiple connections request the same OAuth, only show the leader URL.
- When a callback arrives at a closed port, with a broker it should show a recoverable page instead of a browser connection failure.

### P1: backfill regression tests

At least add:

- `refresh invalid_grant -> tokens invalidated -> one interactive transaction`
- `stored DCR client + new loopback port`
- `settings lease + N session leases -> one DCR/one URL`
- `session waiter 15s timeout -> leader remains alive -> callback at 60s succeeds`
- `old browser URL after replacement -> explicit stale response`
- `OAuth error log contains code/status but never contains token/code/secret`

## 10. Final assessment table

| Problem | Root cause / factor | Assessment |
|---|---|---|
| Re-authentication required after some time | The token no longer exists; interactive authorization follows when refresh does not recover | Direct mechanism confirmed |
| Is the refresh token saved/loaded | The current implementation saves, loads and updates it after refresh | Not a bug |
| Why this refresh failed | Token endpoint error code missing, cannot be uniquely determined | Observability design defect |
| client/token cross-process overwrite | Current canonical pair + file lock protect it; old processes remain a compatibility risk | Not the current main cause / historical implementation risk |
| Second authorization timed out | Session hardcodes 15 seconds and closes its own OAuth session | Implementation bug |
| Why the settings page's 5 minutes does not help | settings/session are different leases and connections | Architecture design defect |
| callback/verifier after timeout | listener closed, current state's verifier cleaned | Implementation basically correct |
| stale state | old browser URLs, abandoned DCR clients, multiple URLs coexisting | Design defect |
| Exa Server Components error | Most likely triggered by old client/new redirect or concurrent stale URLs; server error not captured | Spark boundary defect + Exa page robustness bug |

## 11. One-sentence root cause

Spark wrongly implemented "a Session waits at most 15 seconds for MCP" as "a human OAuth authorization transaction may only live 15 seconds", while the settings page and Session each create their own OAuth/DCR transactions by lease; once refresh is unavailable, the system reuses or rebuilds clients across multiple random callback ports and generates multiple authorization URLs, ultimately causing a guaranteed short timeout and a high probability of hitting the Exa authorization page's unrobust handling of client/redirect/stale transactions.
