# MCP OAuth Client Authentication

> Follow-up design: cross-process OAuth single-flight and the refresh race fix are in `docs/mcp-oauth-two-phase.md` (v4 two-phase connection).
> This document describes the config shape, credential integrity and the settings page boundary; for the provider shape, lock contract and error classification of the two-phase connection, that document is authoritative.

## Background

The MCP 2025-11-25 Authorization spec defines authorization on HTTP-based transports:

- An HTTP/SSE MCP client needs to support the `WWW-Authenticate` challenge, OAuth Protected Resource Metadata (RFC 9728), Authorization Server Metadata/OIDC discovery, Resource Indicators (RFC 8707) and the Bearer token request header.
- stdio MCP does not follow this spec and still reads credentials from process environment variables.
- The access token must not appear in the URL query and must be sent through `Authorization: Bearer <access-token>`.

The current Spark MCP adapter already supports the `stdio`, `http` and `sse` transports, but HTTP/SSE used to support only static headers. When a protected MCP server returns 401, the client must be able to discover the OAuth metadata, complete user authorization or machine credential authorization, save the token and retry the request; otherwise OAuth servers such as Figma remote MCP cannot work out of the box.

## Goals

Fully connect OAuth to the existing MCP client capability:

1. The config layer lets an HTTP/SSE MCP server declare `oauth`.
2. The agent runtime passes `oauth` as is from the UI/desktop protocol, CLI config and plugin MCP config into the MCP adapter.
3. The MCP adapter injects the SDK `OAuthClientProvider` for the HTTP/SSE transport, reusing the SDK logic for the 401 challenge, metadata discovery, token acquisition, refresh, resource parameter and bearer header.
4. Interactive `authorization_code` OAuth uses PKCE, dynamic client registration, a localhost callback, browser authorization, token persistence and a reconnect retry, covering user-authorized servers such as Figma remote MCP.
5. `client_credentials` continues to support machine credential OAuth and does not require a browser.
6. stdio MCP does not consume `oauth` and keeps the environment variable credential path.
7. The end-to-end test uses a local protected MCP HTTP server and a local OAuth authorization server to verify: after an initialize request without a token receives 401, the client discovers the metadata, opens the authorization URL, receives the callback code, exchanges it for a token, retries with the bearer token, and finally listTools succeeds.
8. When the authorization server needs user interaction, the MCP settings page shows a manual "open authorization" entry; by default the system browser is not opened automatically, so that state refresh, background connection or startup checks do not interrupt what the user is doing.
9. When a Session starts MCP, the **caller wait budget** of `authorization_code` OAuth is fixed at 15 seconds; after that the MCP server is marked failed for this session round and the session continues, avoiding blocking the model request for minutes when no manual authorization happens. The 15 seconds is only the wait cap of this caller and not the lifetime of the authorization transaction: the authorization transaction stays alive in the background under a 300 second global TTL, and after completion the background reconnect registers the tools. See `docs/mcp-oauth-two-phase.md`.

## Config

Supported config shapes:

```json
{
  "mcp": {
    "servers": {
      "protected": {
        "type": "http",
        "url": "https://mcp.example.com/mcp",
        "oauth": {
          "type": "authorization_code",
          "clientName": "Spark",
          "scope": "mcp:connect"
        }
      }
    }
  }
}
```

Fields:

- `oauth.type`: supports `"authorization_code"` and `"client_credentials"`.
- `clientId`: OAuth client id; may be omitted for interactive OAuth, and when omitted it is obtained through dynamic registration with the authorization server.
- `clientSecret`: OAuth client secret; needed only for machine credentials or a pre-registered confidential client.
- `scope`: optional; if the MCP server requires a fixed scope, configuring it explicitly is recommended. When not configured the client does not specify a scope on its own, and whether it passes depends on the default policy of the authorization service.
- `clientName`: optional, derived from the MCP server name by default.
- `redirectPath`: optional, used only by `authorization_code`; the default is `/oauth/callback/mcp/<serverName>`, and the actual redirect URI uses a random local localhost port.

## Manual authorization entry

`authorization_code` OAuth is still held by the agent MCP adapter, which owns the PKCE verifier, the localhost callback server and token persistence. The UI does not hold tokens, and OAuth state is not pushed down into desktop main, relay or web remote business state.

The credential persistence key is isolated along five dimensions: `serverName`, `serverUrl`, `clientId`, `scope` and `redirectPath`; a change in any of these authorization semantic fields triggers re-authorization, and the old token or dynamically registered client information is not reused.

When the MCP adapter finds that user authorization is needed, it puts the authorization URL of this pending authorization into the MCP status snapshot, but by default does not open the system browser automatically. After detecting pending OAuth, `mcp/list` should return the current status quickly, rather than waiting for the full 5 minute authorization timeout. After the settings page receives this status, it shows a manual open button on the row of the matching MCP server, and a click opens the same authorization URL through the platform `openExternal`.

The agent runtime still keeps the ability to inject `openAuthorizationUrl` explicitly, for end-to-end tests or specific automation flows to drive the authorization redirect actively; when it is not injected, the authorization redirect must be triggered by a user action in the UI.

The authorization URL is valid only during the current pending authorization; after the user completes browser authorization, the localhost callback returns to the agent, and the adapter completes `finishAuth`, saves the token and reconnects. The access token and refresh token do not enter the URL and are not passed to the UI.

## Session startup timeout

The Session runtime and the settings page status refresh use different OAuth authorization wait policies:

- The Session runtime passes a 15 second OAuth authorization wait cap in `connectConfiguredServers`. If the user does not complete browser authorization right away, only the matching MCP server fails, the model request of this round is not blocked, and the background authorization transaction is not terminated (see the separation of caller budget and transaction lifetime in `docs/mcp-oauth-two-phase.md`).
- The `mcp/list` settings page status refresh does not pass a session cap and still uses the default authorization window of the adapter; after finding a pending authorization it returns the URL quickly and keeps waiting for authorization to complete in the background.
- When the settings page and a Session hit the same pending OAuth connection, they share only the authorization URL, PKCE/state, callback and the lifecycle of the underlying connection; each caller still uses its own `oauthAuthorizationTimeoutMs` and `AbortSignal` wait boundary. After a single caller times out or cancels, it returns the runtime snapshot at that moment, and must not close an OAuth session that other callers are still waiting on.
- The ordinary `timeoutMs` of the MCP transport constrains only protocol requests such as connect/listTools/callTool, and should not stretch the 15 second OAuth callback wait of the session again.

## Concurrent authorization transaction boundary

OAuth state is split into transaction state and a config-level snapshot, and independent fields must not be stitched across lifecycles:

- Dynamic registration client information and the PKCE `code_verifier` both belong to a single transaction while authorization is in progress. The provider must fix this transaction's client within the same OAuth `state` lifecycle; when the SDK registration stage and the authorization code exchange stage call `clientInformation()` repeatedly, it must not re-read a client published by another transaction. The dynamic registration result is also written immediately to the legacy client key, as a recovery seed for a new authorization started after the provider is rebuilt; the current transaction still uses only the client fixed in memory, and cannot be rebound because of concurrent registration.
- After a token is exchanged successfully, the dynamic client information and the `access_token` / `refresh_token` form one config-level canonical credential pair. The pair must be written in the same credential key and published atomically through one read-modify-write with a cross-process lock; continuing to overwrite the shared `client_information` and `tokens` keys separately is forbidden, otherwise the client and token written last may come from different transactions.
- Provider reads of the canonical pair must also go by snapshot. `clientInformation()` and `tokens()` of the same provider read the same pair, to avoid being replaced by another process between two independent file reads. The cache can be marked as loaded only after shared credential I/O, parsing and snapshot derivation all succeed; a lock timeout or a temporary I/O failure must keep it unloaded, so that the next call of the same provider can retry.
- Discovery metadata is still a config-level shared cache; the PKCE verifier stays isolated by OAuth `state` under the credential prefix. Different adapters, different callback ports or concurrent reconnects must not read or write the same verifier key.

Each `authorization_code` authorization keeps its own random `state`, PKCE verifier, localhost callback server and dynamic port. When one caller times out, cancels or closes, it may only close its own callback server and clean up the verifier/client of this transaction; it must not clean up other pending authorizations under the same MCP config, and must not unconditionally delete the config-level canonical pair.

After an invalid client/grant, the SDK calls `invalidateCredentials()` and retries. The provider may only delete the canonical original snapshot it actually read or published: the deletion must compare the current value with the expected value inside the credential file lock, and delete only on a match. If another process has already published a new pair, the compare-and-delete must fail and keep the new value; the current provider then clears its local snapshot and reads again. Comparing only `publishedBy` with the current state is not enough to cover refresh, because a refresh session legitimately consumes the pair published by a previous state.

Upgrade compatibility uses a two-way compatibility window: `saveTokens()` atomically publishes the v2 canonical pair and the matching legacy `client_information` / `tokens` mirror in the same credential file critical section. The v2 reader adopts a new token written alone by an old process only when the legacy client is the same as the canonical client, in which case it can confirm it is a refresh of the same client; a missing legacy token still means the old process has invalidated. If the legacy client and token both change relative to the canonical, the old format without a generation cannot prove they come from the same transaction, so the v2 reader must keep the legacy client, discard the untrustworthy token and re-authorize, and speculative stitching is forbidden. The v1 canonical has no mirror commitment, and prefers a legacy tokens update only when it was rewritten by an old process and its identity can be confirmed. After all supported versions that share credentials can read the canonical, the legacy keys are removed through a separate migration version. The CLI and desktop may be upgraded independently while sharing the credential file, so when a client meets an unknown canonical version it must keep the original value and fall back, and must not delete a new version snapshot as corrupt data.

After a token is exchanged successfully or the authorization session closes, the verifier of this transaction should be cleaned up. The callback server continues to use `listen(0)` to allocate a random port, and introduces no fixed port or cross-process port mutex.

The random port, listening socket and OAuth `state` of the localhost callback belong to the current process, and after the process exits the original browser callback can no longer be delivered; rebuilding the provider only restores the registered client and starts a new authorization attempt, and does not promise to restore an already invalid callback URL. The verifier cleanup after authorization completes is best-effort; a cleanup failure must be recorded in the security log, but must not turn an already successful token exchange or connection retry into a failure.

## Shared credential file integrity

The CLI adapter and the desktop host process both read and write the same `credentials.json`. All read-modify-write changes must follow the constraints below:

- The whole read-modify-write critical section uses the same cross-process file lock; locking only a single `writeFile` cannot prevent an old snapshot from overwriting a key another process just wrote.
- Writes must create a temporary file in the target directory, set private file permissions and then replace atomically through rename; transient rename-busy errors on macOS/Windows need a bounded retry.
- Only `ENOENT` means an empty credential file. Corrupt JSON, an invalid schema or other read errors must first idempotently keep, by content hash, one `.corrupt-<content-hash>.bak` evidence file with `0600` permissions, and then throw an error; the same corrupt content produces only one backup no matter how many processes read it repeatedly. Degrading corrupt content to `{}` and continuing to save is forbidden, otherwise all credentials would be wiped.
- The lock covers only local credential I/O, and does not cover waiting for browser authorization, the network token exchange or the 15 second Session authorization window.

Concurrency diagnostic logs record only safe identifiers: process PID, adapter instance id, credential key prefix, a short hash of the OAuth state and the callback port. The verifier, authorization code, access token, refresh token or client secret must not be recorded.

## Impact and use case boundary

The impact surface of this integrity fix is limited to `persistence + validation/recovery`, and it does not change the settings page interaction, the MCP protocol DTO, or the desktop continuous or web-remote replayable delivery semantics.

| Trigger                                          | Ownership boundary           | Result that must be kept                                                                         |
| --------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| Two adapters start authorization on the same MCP config at the same time      | OAuth transaction state     | The two states each read their own verifier/client, and both pass strict PKCE and code/client binding validation |
| Two authorization transactions succeed one after the other and publish tokens              | OAuth config snapshot     | The canonical client and tokens always come from the same transaction, and a later refresh has no identity mismatch               |
| An old process registers a new client interleaved with another old process refreshing | Version compatibility window       | Without a generation, discard a token whose ownership cannot be proven and re-authorize, without stitching different identities                     |
| A failed transaction and a successful transaction wrap up concurrently                    | OAuth credential invalidation     | The failed side may only compare-and-delete the old snapshot it read, and must not delete the pair newly published by the successful side            |
| CLI and desktop host write different credential keys at the same time        | Shared credential persistence     | Both changes are kept, with no whole-file lost update                                          |
| The credential file is invalid JSON or schema                 | Credential recovery           | The save fails, the original file is not overwritten, and a diagnosable backup is produced                                             |
| A single authorization wait times out or closes                        | OAuth transaction lifecycle | Only the callback/verifier of this state is cleaned up, with no effect on other pending states                          |

Merging the settings page and the Session adapter instance is not done in this fix for now.

The two items, cross-process OAuth leader/lease and refresh-token single-flight, were promoted after real process/PID runtime evidence was added, and became the v4 two-phase connection design, see `docs/mcp-oauth-two-phase.md`. That design replaces the earlier "not adding for now" statement of this section:

- Passive connections use a pure `AuthProvider`, with zero listeners, zero discovery and zero DCR;
- All refreshes (proactive and reactive) go into one cross-process refresh lock independent of the credentials file;
- Interactive authorization uses a separate authorization lock for two-level single-flight, cross-process and in-process, and the DCR client lives only in memory within the authorization transaction;
- The canonical pair adds a `generation` unique to each publication, and invalidation uses a generation-conditional transaction.

## Settings page status-only refresh boundary

- OAuth pending, the follow-up after the authorization callback, and the refresh when returning from the browser to the app all use `mcp/list mode=status`, which only reads the runtime status and does not run connection set convergence.
- An ordinary full `connect` is still responsible for converging added, deleted, config-changed and stale servers; if a same-name server has an unchanged config and an authorization-code OAuth is already waiting for the callback, the repeated convergence must reuse that pending connection, and must not close the callback/session or generate a new authorization URL.
- The pending/follow-up cache, config load readiness, queued requests and response merging must be bound to `workspaceKey = workspaceIdentity?.trim() || workspacePath`. On a workspace switch the old config and OAuth cache are cleared immediately; an old workspace runner request not yet sent is dropped directly, the result of an already sent request must not be merged into the new workspace, and the env, headers or OAuth `clientSecret` of the old workspace must not be sent to the new local or remote Agent.
- The follow-up is a bounded retry window triggered by the edge when pending disappears; once created, a status snapshot merge in the same workspace cannot clear it. The window ends only when retries are exhausted, the workspace switches, pending is entered again, or polling is explicitly stopped.
- Pending status polling uses a 5 minute wall-clock deadline computed from the window creation; the deadline is checked before each scheduling and after each request completes, and the request count must not approximate the duration, so that a slow request does not stretch the polling window to hours.
- status-only and full connect use independent request epochs; when status-only starts it advances only its own epoch, does not clear the authorization/tool count, does not project other changed/unknown rows into connecting, and cannot invalidate the result of a connect in progress.
- When a status-only request fails, the settings page keeps the existing status snapshot, authorization URL and the connection state of other MCPs; it must not clear the snapshot or mark errors in batch as a full connect failure would.
- If an old Agent rejects `mode=status`, the service must not omit `mode` and silently retry the default `connect`, and should return a stable "status-only not supported" error code. After recognizing it the settings page keeps the existing UI snapshot, stops the pending/follow-up timed polling and focus refresh, and prompts the user once to upgrade or restart and then reopen the MCP settings to run a full refresh; probing is allowed again only after a workspace switch or a successful explicit full refresh, to avoid continuous warnings or a compatibility path changing the runtime connection set.

## Spec basis

- MCP Authorization specification: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
- TypeScript SDK OAuth providers: https://www.npmjs.com/package/@modelcontextprotocol/sdk

## Non-goals

- OAuth tokens are not pushed down into desktop main, relay or web remote business state; OAuth behavior exists only in the HTTP/SSE transport of the agent MCP adapter.
- No separate Agent runtime or separate MCP runtime is created for the phone `/remote`.
- No renderer-embedded OAuth WebView or popup login is implemented; interaction still uses the system browser + localhost callback, and the settings page button only opens the same authorization URL explicitly.
- No OAuth flow is added for stdio MCP.

## Verification

Automated verification needs to cover:

- The config schema accepts HTTP/SSE `oauth.authorization_code` and `oauth.client_credentials`, and rejects configs missing required fields.
- The Spark Protocol DTO keeps the `oauth` config in the session create/resume/mcp list chain.
- The MCP adapter passes `authProvider` to the HTTP/SSE transport, and static headers are still kept.
- The MCP status snapshot returns the authorization URL when authorization_code OAuth is pending, and the settings page shows the manual open button.
- The end-to-end test confirms that a protected Streamable HTTP MCP server connects successfully and lists tools after 401 -> authorize redirect -> callback code -> token -> retry.
- A strict fake authorization server returns a different client on each dynamic registration, and verifies the binding of the authorization code, client, redirect URI and S256 challenge/verifier; two concurrent adapters must each complete authorization.
- After concurrent transactions complete, the persisted canonical client/tokens must come from the same transaction; a new provider refreshing with this pair must not fall back to repeated authorization.
- When one transaction fails and triggers credential invalidation, it must not delete the canonical pair just published by another transaction.
- No key is lost when same-process concurrency and independent Node process concurrency write the shared credential file.
- Both the CLI adapter and the desktop credential service refuse to overwrite a corrupt credential file, and keep `.corrupt-*.bak` evidence.
- When the same corrupt credential is read repeatedly by the same process or multiple processes, the backup is idempotent by content and has `0600` permissions; new diagnostic evidence is created only after the content changes.
- After a new provider publishes, an old provider can still read the legacy pair; after an old provider refreshes or invalidates, the new provider must not keep reading a stale canonical.
