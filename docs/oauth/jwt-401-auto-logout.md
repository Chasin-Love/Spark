# Spark Login Credential Invalidation and Re-login

## Local Recovery of the Project Location Cache

`project-key-location:v1:*` is a re-queryable cache of organization, project and Key ID, not a login fact.
When reading this cache clearly hits a decryption error, the project Token owner tries one local rebuild in the current resolution:
first check the request generation, then re-read the target record under the credential file shared lock through the Host-private cache recovery port.
If the record has been repaired, reuse the new value; if it was deleted, treat it as a cache miss; only if it still cannot be decrypted is that entry deleted.
Ordinary IO, file corruption or permission errors do not perform deletion and must not be treated as a cache miss.

```text
Location decryption fails → check current generation → re-check / conditional delete under the shared file lock
                              → repaired: reuse; missing or still corrupt: query location → issue Token
Location query or issuance fails → existing error classification
                    ├─ network / timeout / service error / project permission → keep the valid login, return failure
                    └─ current login confirmed invalid → existing auth verification / login recovery entry
```

The recovery port only modifies the target cache and does not read or clear OAuth, Bot, manual Key, other accounts or project records.
A successful recovery does not broadcast login expiry, log out or restart the App. After a failure there is no recursive retry in this resolution.
A single client keeps the existing pending merge; across windows the shared file lock protects "re-read and delete", forbidding deleting
a record already repaired by another write. Both success and failure paths must check the generation before recovery side effects and before their storage commit; location saving and 404 deletion also pass
the same check into local storage and check it inside the shared lock, preventing a commit after invalidation while waiting for the lock.

This port is a local storage capability of the Host and does not extend the Renderer/RPC contract of ICredentialService;
consumers without the recovery port keep the original failure semantics. Short-lived Tokens are not written to disk, and the location namespace, encryption algorithm and
login credentials stay unchanged. Desktop and phone shared-host use the same Token owner, adding no UI state source.

Observability: after confirming the current generation and having a recovery port, first record `project_token_location_unreadable`,
then call the recovery port; when the port returns and the generation is still valid, keep `project_token_location_recovery`.
The latter only means the in-lock re-check returned, not that the location query or token exchange succeeded. An IO failure inside recovery still keeps the preceding event;
a later query failure keeps both events and the existing failure code. Ordinary read errors, no recovery port and already invalidated requests do not record
the recovery-start event. Events contain only family, stage and a fixed code, and no account, cache key, ciphertext or raw exception.

Acceptance: concurrent recovery of a real encrypted file, repair committed first, generation invalidated while waiting for the lock; automatic rebuild when a valid OAuth
coexists with a bad location; the login is kept when rebuild fails; no recovery after an old request is cleared. The original login-invalidation unit tests are kept.
This fixes a confirmed cache recovery gap and does not claim to have determined the original trigger of the user's original exception.

## 2026-10-12: Business Credential Revocation Recovery

When the business access_token of the current active BigModel/ZAI provider is clearly rejected, reuse OAuthService's conditional logout, derived credential cleanup and Host broadcast; the Renderer clears the user display, shows the existing 「登录已过期」 (Login expired) prompt, and after confirmation goes directly to the Welcome login entry, without restarting the App or refreshing the Web.

Startup cache recovery checks both the shared JWT and the JWT exp of the current business access_token; if either is clearly expired it is re-checked inside the original session queue and returns reauthentication-required. A business token with no exp / unparseable does not cause logout on that basis, and remote revocation is confirmed by later requests; no new startup network request or timed expiry check is added.

The business request scope is the current environment and current platform's `/api/biz/`, `/api/pay/` and the configured userinfo URL, and Authorization must exactly match the current business token (compatible with bare token and Bearer). Ordinary model Key/PAT, other platforms/environments and old tokens are not business auth invalidation.

Invalidation evidence: HTTP 401, or HTTP 200/403 with a complete JSON numeric code=401. A business request's empty-body HTTP 200 or ordinary HTTP 403 first uses the same request credential to read-only verify the current platform's customerInfo; only if the verification returns a clear 401, or BigModel customerInfo's verified logout semantics (HTTP 200, zero-byte body), does it enter conditional logout. ZAI empty body, HTML, corrupt JSON, network/timeout and 5xx do not prove credential invalidity. When customerInfo itself returns an ordinary 403 it is not probed again.

Identity verification reuses the existing network transport, an independent request ID and a bounded timeout, and does not go through the recursive observation chain. Concurrent verifications of the same identity keep only one in-flight Promise, deleted when it ends, and login validity is not cached; no token, Cookie, raw account response or derived Key is recorded. The original business response is still handed to the caller, and the copy read does not steal the body. After confirmation OAuthService still re-checks the original request credential inside the session mutation queue and cleans up; an old response/verification cannot clear a new login with a swapped token or a switched platform.

The startup local token check runs through OAuthCredentialRepo's unified decryption error classification and corrupt-session cleanup, and enters the OAuthService session mutation queue. When corruption is confirmed it returns signed-out, clears registered OAuth credentials and derived auth state, and keeps independent credentials such as Bot/PAT; ordinary IO/RPC exceptions continue to be thrown. At queue admission the recovery generation is re-checked, and an old recovery must not clear a new login committed later. BigModel old-data migration starts only after the local credential check succeeds.

The Host background credential repository may find corruption inside the Account Source's own refresh resolver; after the local OAuth deletion completes, its callback submits a derived account refresh and observes errors, without waiting for that refresh to finish, avoiding the loop "refresh reads credential → clean → wait for next refresh round". OAuthService's normal logout still waits for the original derived cleanup callback, and the Account Source keeps owning and serially running its refresh rounds.

Response copy observation, identity requests and identity body reads are all controlled by the original request signal/timeout. On cancel it closes out immediately per the existing ApiError contract, releases timers and the observation subscription, and does not commit a late invalidation notice. Each caller of a shared verification cancels independently; the transport is cancelled only when the last subscriber leaves, so one request's cancel does not affect others. Desktop continuous and phone shared-host/replayable keep reusing the existing auth owner and do not change message recovery semantics.

The identity-verification customerInfo request uses the existing login business API convention of a bare token for both BigModel/ZAI, consistent with createBigModelLoginAuthHeaders / createZaiLoginAuthHeaders. That the original request classification is compatible with Bearer does not mean the verification endpoint also accepts Bearer; a 401 caused by the client adding a wrong prefix must not be interpreted as credential invalidity. Regression covers both platforms, bare/Bearer headers on the original request, and that a valid identity meeting an empty 200 / ordinary 403 is not cleared and not broadcast.

```mermaid
flowchart LR
  A[Current business token request] --> B{Explicit 401}
  B -->|Yes| D[OAuthService in-queue credential re-check]
  B -->|Empty 200 or ordinary 403| C[Same-credential identity verification]
  C -->|Confirmed invalid| D
  C -->|Normal or insufficient evidence| E[Keep login, original request error]
  D -->|Still matches| F[Clean up and broadcast]
  D -->|Credential swapped| G[Ignore old result]
  F --> H[Expiry prompt, confirm to enter login page]
```

The state owner is still the Local Host OAuthService, and verification holds no second copy of session state. Phone shared-host keeps consuming the existing broadcast and current login entry; no new Host, RPC, timed polling or automatic token swap. The website and the OAuth issuing side's session lifecycle are not modified.

The Renderer reads the owner's active provider when showing the prompt and when the prompt ends; if a new login has been committed, the old expiry event is ignored, and the new avatar is not cleared and the login page is not opened again. The prompt only keeps this component's in-flight marker for de-duplication and does not maintain a second copy of auth state.

Acceptance: BigModel/ZAI business API/PAT issuance explicit 401 all clean up and prompt; the empty response from a BigModel website logout enters the same flow via identity verification; a normal identity's empty business response / permission 403 does not log out; ZAI does not judge invalidity from an empty response; concurrent verification runs only once, and old results do not clear a new session; Electron covers explicit invalidation on both platforms and BigModel empty 200, and after confirmation sees the login entry with no RelaunchApp sent.

## Compatibility Boundaries and Historical Reasons

An earlier fix added HTTP 200 numeric business 401 for three identity/plan APIs, but did not cover the PAT issuance entry and the empty customerInfo response after BigModel logout. So the avatar was still kept while plan requests kept failing. Current behavior follows the revocation recovery rules above.

Response copy reading is limited to 64 KiB and at most 1 second each time; a timeout, over-limit or parse failure cancels the observation copy and returns the original response. SSE is not read and not waited to end. Environment isolation tests explicitly inject neutral production/test addresses and do not depend on real environment domains differing; both bare token and Bearer are covered.

Reuses the original dialog, i18n and theme, and does not change the broadcast protocol, the credentials.json format or the desktop-continuous / web-remote-replayable message semantics. The standalone CLI, in-WebView requests and the Agent official MCP transport that bypasses NodeApiClient add no interceptor.

## SG-01: Session Commit Protection for Late 401s (2026-09-09)

Cause: after the classifier reads an old access token, the same platform may complete a new login; re-checking only the active provider would still let the old response through. The classification result is only a candidate and cannot directly authorize clearing the current login.

The Host hands the request's URL/Authorization to OAuthService's local `logoutIfCurrentCredentialRequest`. This method re-classifies inside the existing `sessionMutationQueue` and clears credentials in the same queue task; only when clearing actually succeeds are derived providers notified and the expiry prompt broadcast; a derived config cleanup failure logs a warning and still keeps the prompt for the logged-out session. Every candidate is enqueued, so a new credential's 401 is not dropped while an old candidate waits. The original manual logout, JWT judgment and API allow-list stay compatible, with no UI/RPC method added. The factory returns the concrete OAuthService for same-module Host assembly to call, and the local method is not added to IOAuthService's cross-end contract.

```text
HTTP 401 -> initial classification -> request credential enters the OAuthService session mutation queue
                           |
              new login/refresh commits first -> credential mismatch -> ignore, no broadcast
              old 401 commits first   -> verify and clear -> broadcast
                           |
              a later new login is still written in the original queue, not overwritten by the old cleanup
```

The refreshToken network exchange stays outside the queue, and the write-back enters the same queue and checks the pre-exchange session generation, provider and access token; an expired refresh must not revive credentials after logout or overwrite a new login. No refresh capability is added, and the current BigModel/ZAI adapters provide no refreshToken exchange.

The state owner is still the current Host's OAuthService; this queue serializes this instance's login, logout and refresh write-backs, introducing no cross-process transaction or credentials.json format change. Concurrent file operations across Host/CLI keep following the original credential storage boundary. The attachment and broadcast boundaries of desktop continuous / phone replayable are unchanged; after the current prompt is confirmed it goes to the login entry.

### Todo103 Integration Constraint: Keep the Logged-Out Account Identity

Conditional logout, like manual logout, reads the original account's accountIdentity inside the session queue and before clearing credentials,
then hands provider + accountIdentity to the existing derived cleanup callback. It must not revert to the old platform-only cleanup entry,
nor guess the identity after the credentials are emptied. The out-of-queue derived cleanup still follows the existing service boundary of cleaning by account identity;
it does not redo account state sync or cross-Host transactions. Regression must cover BigModel/ZAI identity passing on both ends, manual logout
error semantics, concurrent duplicate 401s, and an old request returning after a new login/refresh not clearing by mistake.

Regression: the classifier reads an old token then the same platform swaps in a new token; the same platform logs in again before the candidate is enqueued; a new session write waits during the invalidation re-check; a refresh result returns after logout; a normal current-token 401 still triggers only the original cleanup and prompt. The queue boundary is proven by isolated service-layer controlled-timing tests, Electron AUTH-06 re-checks the normal 401 chain; that an old token's race does not broadcast is covered by service-layer controlled tests.

## CR-01: Isolate URL Config Exceptions (2026-09-09)

Cause: when candidate addresses are built together, an exception in the business base URL blocks another valid userinfo address; building the full platform config just to get userinfo also introduces exceptions of unrelated authorization/login addresses.

Only in the access token classification phase safely parse the request address, and build and parse the customerInfo and userinfo candidates separately; illegal addresses (including relative addresses and non-HTTP(S) protocols) only skip themselves and do not block valid candidates. When all candidates are invalid or the request address is illegal it returns false, and the HTTP response is handed back to the caller as usual. A blank override still reuses the original config's default address rules. userinfo address parsing is shared by the platform config and the classifier, does not change the platform's original config validation at startup, and does not output raw config or credentials.

Acceptance: an invalid BigModel/ZAI userinfo does not affect a valid customerInfo; an invalid business base does not affect a valid userinfo; unrelated config exceptions do not take part in classification; blank override, illegal request and all-candidates-invalid each have regression, and the original JWT branch does not depend on the new URL parsing.
