# Exa MCP OAuth fix implementation handoff brief (v4)

> Handed over from the staging conversation (2026-08-14). This worktree has completed the phase-one root-cause analysis (see `exa-oauth-reauth-analysis.md` in the same directory). This document is phase two: land the spec per the v4 plan and implement PR1-3.
> You are the implementer. The reviewer has finished three adversarial review rounds.

## 0. First step: absorb the third-round final-review conclusion

The reviewer's final review (v4 convergence review) conclusion is delivered separately:

- If the conclusion is "implementable": execute this brief directly. Before the final conclusion arrives, do the review-independent step 2 spec skeleton below first.
- If the conclusion still has blockers: absorb the blockers into the design (revise the matching spec sections); a blocker only affects the details of its own PR and does not overturn the two-phase overall architecture (that architecture's direction was confirmed across two review rounds).

## 1. Background and the two root causes (settled, do not re-analyze)

The production package is `@modelcontextprotocol/client@2.0.0` (`apps/spark-cli/packages/adapters/package.json:105`). Note the repository also has `@modelcontextprotocol/sdk@1.29.0`; do not read the wrong package.

- **Root cause 1 (refresh race)**: multiple CLI processes share `~/.spark/v2/credentials.json`; `withFileLock` covers only credential reads/writes, not the network token exchange; when the access token expires, each process concurrently refreshes with the same refresh token, hits the server-side rotation reuse-detection, the token family is revoked → SDK invalidate tokens → re-authorization required.
- **Root cause 2 (re-authorization dead loop)**: the DCR-registered client locks `redirect_uris` to the random callback port from registration time; the callback server changes ports on every `listen(0)`; when the redirect_uri mismatches, the authorization server (RFC 6749 §4.1.2.1) forbids redirecting back and renders the error page in place (the Exa "Server Components render error" the user saw) → the callback never arrives → timeout, and retries never self-heal.
- Key code: `apps/spark-cli/packages/adapters/src/mcp/oauth.ts` (595-line single-file provider), `src/auth/localhost-callback.ts`, `src/mcp/index.ts` (connection orchestration; after a successful connect the oauthSession lives long and is only closed in closeRecord), `src/auth/shared-credentials.ts`.

## 2. The v4 plan (two-phase connection, three review rounds done)

### Design principles

1. Passive connection has zero listener / zero discovery / zero DCR.
2. Only interactive authorization builds a listener, single-flighted across processes, with the DCR client transactionalized in memory.
3. All refreshes (proactive + reactive) funnel into one cross-process file lock.
4. Deterministic OAuth errors CAS-invalidate; only non-deterministic errors fail soft.
5. 15 s is the caller wait budget; the authorization transaction's global lifetime is 300 s; the two are separate.

### Phase 1 runtime: pure minimal AuthProvider

client@2.0.0 supports this natively (`node_modules/@modelcontextprotocol/client/dist/index.d.mts:186`): with a pure AuthProvider (only `token()` + `onUnauthorized()`), the transport's `_oauthProvider` is empty (`dist/index.mjs:4978-4980`), a 401 only calls our `onUnauthorized` and retries once automatically; the SDK's auth()/discovery/DCR do not participate at all. **Do not** pass an OAuthClientProvider to the runtime transport (it would be wrapped by adaptOAuthProvider and 401 would go through SDK auth(), bypassing our lock).

```ts
{
  async token() {
    const pair = await loadCanonical();
    if (!pair?.tokens) return undefined;                  // → 401 → onUnauthorized
    if (!isNearExpiry(pair)) return pair.tokens.access_token;
    return refreshUnderLock(pair);
  },
  async onUnauthorized() {                                // the transport retries once automatically afterward
    const pair = await loadCanonical();
    if (!pair?.tokens?.refresh_token) throw interactiveRequired();
    return refreshUnderLock(pair, { reactive: true });
  },
}
```

refreshUnderLock (`refreshAuthorization` imported from `@modelcontextprotocol/client`, verified to exist):

```
withFileLock(<standalone refresh lock file, basename only hash/hyphens, no colon - illegal on Windows>, async () => {
  cur = loadCanonical()
  cur.generation !== pair.generation → return cur.tokens?.access_token    // merged, zero second requests
  meta = resolveAsMetadata()
    // if discovery_state exists and is unexpired (self-set TTL 24h) → use it directly
    // missing/expired → discoverOAuthServerInfo() once (public metadata) → write back → continue
    // discovery failure → fail-soft, return the current value, never treated as grant invalidation
  next = refreshAuthorization(meta.url, { ...meta, clientInformation: cur.client, refreshToken, resource })
    success → publishCanonical({ client unchanged, tokens: next, obtainedAt: now }); return next.access_token
    invalid_grant  → compareInvalidateTokens(cur.generation); throw interactiveRequired
    invalid_client → compareInvalidateBoth(cur.generation);  throw interactiveRequired
    network/5xx → fail-soft, return the current value
})
```

- `interactiveRequired()` = an error with a stable code + symbol brand (not only instanceof, robust against duplicate bundle loads). The SDK rethrows non-OAuthError as-is and the transport keeps identity with `Symbol.for("mcp.authSeamEscape")` (`index.mjs:2263,2270-2277`); the adapter must recognize it before `failConnection()` (around `mcp/index.ts:570`) and create a new transport for Phase 2 (a transport closed by negotiation cannot be reused, `index.mjs:3283`).
- The canonical credential structure gains `obtained_at`/`expires_at`/`issuer` (issuer is a stored field only, no per-AS keying this round). **Migration**: an old record without time fields → treat as near-expiry and try one refresh under the lock (the in-lock reread guards against multi-process concurrent triggering); if that attempt gets invalid_grant (the old family was already dead, exactly the exa on-site case) → compareInvalidate + enter Phase 2; this path is correct.
- 403 insufficient_scope: with a pure AuthProvider the SDK ignores the default 'reauthorize' and throws `InsufficientScopeError{requiredScope,...}` directly (`index.mjs:5010`) → the adapter computes unionScope = token.scope ∪ requiredScope → enter Phase 2 with unionScope (used by both DCR's clientMetadata.scope and authorize), otherwise the 403 loops forever.

### Phase 2 interactive authorization: standalone authorization lock + baseline generation + real abort

```
G0 = current canonical generation (baseline)
tryAcquire(authz-lock:<hash>, maxWaitMs≈0)          // standalone lock file, not locking the main credentials file
 ├─ not acquired → follower: polls canonical, generation ≠ G0 means back to Phase 1 reconnect
 │            when the caller budget (session 15s / settings 300s) runs out → report "authorization in progress elsewhere", keep waiting in the background
 └─ acquired → leader:
      reread inside the lock: generation ≠ G0 (someone else finished during the wait) → release the lock and done
      listen(0) random port (give up port reuse completely - the listener lives long across the connection, reuse will collide)
      interactive OAuthClientProvider (fresh state, scope = unionScope):
        clientInformation(): static configured clientId → return it; otherwise undefined
                            → the SDK will re-DCR with the currently live listener's URL → redirect_uri mismatch eliminated at the root
        saveClientInformation(): write to transaction memory only (the only production reader in the repo is oauth.ts, verified;
                                 client@2.0 backfills issuer for old clients and calls saveClientInformation back,
                                 interactive semantics = memory, passive has no such method, canonical is not polluted)
        tokens(): undefined (does not trigger refresh)
        saveTokens(): atomically publish canonical+legacy with saveMany inside the lock (client comes from transaction memory, same authorization as tokens)
      authorization URL + state written to the shared pending_authorization key (with TTL) → both the session TUI and the settings page can read it for display
      wait for the callback up to the global TTL 300s
      on abort, AbortController really cancels listener/fetch/finishAuth
        // the existing withTimeout only ignores late results without cancelling (timeout.ts:1); without a real abort a late
        // token exchange would still publish, and the fencing (= the lock) would leak
      finally: release the lock + delete the pending key + close the listener + destroy the transport → **back to Phase 1 reconnect**
```

- **The Phase 2→1 handoff is a hard requirement**: after a successful authorization, the Phase 2 transport must be discarded and Phase 1 reconnected with the passive provider. Reusing the Phase 2 authenticated transport would make runtime 401s go through SDK auth(), bypassing the refresh lock.
- The worry about using a standalone authorization lock versus a marker/long lock has been disproven by the code: `withFileLock`'s maxWaitMs limits acquisition, not holding (`packages/shared/src/node/privateFilePersistence.ts:51`), and a live-PID lock is not stale-collected (`atomicFileLock.ts:69`); `67666ea256` fixed waiters wrongly cleaning up after timing out. The lock itself is the fencing.
- `EACCES/EMFILE/ENFILE/EADDRNOTAVAIL` and all other listen errors are handled as leader failure (release the lock and retry/report); EADDRINUSE gets no special handling.
- localhost-callback state check: on mismatch → reply 400 but **must not reject its own callback promise** (keep waiting for the correct callback); on matching state with `error=access_denied` → settle as failure immediately.

### PR sequence (order cannot be reversed)

| PR | Content |
|---|---|
| PR1 | localhost-callback: mismatched state does not poison the promise; matching state with error=access_denied settles immediately. oauth.ts: invalidateCredentials branches and authorization/refresh events get warn-level logs (no token plaintext) |
| PR2 | Phase 2: standalone authorization lock + fresh DCR transactionalized in memory + in-lock atomic publish + pending_authorization shared key + caller budget separated from transaction lifetime + real abort. **Fixes root cause 2**. Note: when PR2 lands, Phase 1 is still the current provider, and the interactive path is first wired onto the new Phase 2 orchestration |
| PR3 | Phase 1 switches to the pure AuthProvider + refreshUnderLock (lock + merge + deterministic-error CAS invalidation) + obtained_at/expires_at migration + discovery TTL + 403 unionScope passing + Phase2→1 handoff. **Fixes root cause 1**. PR3 must come after PR2: once Phase 1 switches to the pure AuthProvider, the SDK no longer initiates interactive authorization on its own, and without PR2 in place the user cannot authorize |

## 3. Execution contract

1. **Spec first**: update `docs/mcp-oauth-client-auth.md` first (promote the two deferred items there, cross-process OAuth leader/lease and refresh single-flight, into the v4 design, and add the two-phase sequence diagram; repository conventions in apps/spark-cli/.claude/CLAUDE.md). Add `docs/mcp-oauth-two-phase.md` or merge it into the previous document, your judgment, keeping the document structure consistent.
2. **Each PR committed independently** (conventional commits, e.g. `fix(adapters): ...`), with `npm run lint` and the related tests run before committing. Work on the current branch `exa-oauth-analysis` (based on staging bfc91c54a9); do not push, do not open an MR, stop and report when done.
3. **Test matrix** (acceptance gate per PR, use the production client@2.0.0, switch the existing e2e over from direct sdk@1.29 imports):
   - PR1: a wrong-state request arrives first, the correct request arrives later → still succeeds; access_denied → fails immediately.
   - PR2: two real child processes race for leader → exactly one listener / one DCR / one authorization URL; A times out and B takes over, A's late saveTokens must fail (fencing); on the ServerError/403 path with the old canonical still present, the leader must not treat the old token as a new generation.
   - PR3: first connection with no credentials asserts zero discovery / zero DCR / zero listener; a strict-rotation server + barrier with two processes produces only one refresh request (see the feat/cli-opt branch 22ba5d86c4 test `mcp-oauth-proactive-refresh.test.ts`; the file layout has diverged, do not cherry-pick directly); invalid_client asserts the client+tokens pair is invalidated wholesale; an old canonical without time fields → exactly one refresh attempt, not repeated.
4. **Reference implementations** (read-only reference, no cherry-picking, the file layout has diverged): `git show e2b55fcd46` (the fixed-port direction, already rejected, look only at the static client configuration part), `git show 22ba5d86c4` (the refresh lock and barrier test ideas).
5. Known limitations go into the spec and are not fixed this round: issuer does not take part in keyPrefix keying (stored field only); in remote SSH/container scenarios the callback is unreachable across hosts (an existing problem).
6. On a design-level dilemma (for example the final review conclusion conflicts with this brief irreconcilably), stop and list it in the report; do not decide architecture changes on your own.

## 4. Runtime evidence (collected during locating, for verification)

- Logs: `~/.spark/cli/log/zcode-2026-08-1{1,2,3}.jsonl`; the only successful authorization was 8-11 11:27, and after the refresh failed on 8-12 09:00 there were 121 authorization.required and 0 completed.
- Credentials: `~/.spark/v2/credentials.json` key prefix `mcp:oauth:c50fd1fa...`; exa's `client_information` is present (redirect_uris locked to 127.0.0.1:54735) and `tokens` has been deleted. notion/linear/canva/atlassian likewise lock historical random ports, the same kind of hazard.
- Reproduction: the authorization page's rendering for a mismatched redirect_uri was verified live (auth.exa.ai renders the error page in place).
